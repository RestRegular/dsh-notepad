/**
 * dsh-notepad — one-time storage migration.
 *
 * 0.14 and earlier wrote the note to `<workspace>/.dsh/notepad.json` and pasted
 * images to `<workspace>/.dsh/notepad/images/`. 0.15 moves both into the
 * plugin-owned directory `<workspace>/.dsh/dsh-notepad/`, so DSH's own `.dsh/`
 * contents and the plugin's files stop sharing one level.
 *
 * The migration copies instead of moving: the old files stay exactly where they
 * were and keep working as a backup for a downgrade, while the new location is
 * seeded once. It is idempotent by construction — the note is only copied when
 * the new file does not exist yet, and an image is only copied when its target
 * name is still missing. Nothing here deletes anything.
 *
 * Image references inside the note are rewritten on the way across
 * (`.dsh/notepad/images/…` → `.dsh/dsh-notepad/images/…`), and the same rewrite
 * runs whenever a note is read, so a workspace whose note was written by an old
 * build still resolves its images after the move.
 *
 * @module dsh-notepad/lib/store-migrate
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  IMAGE_DIR,
  LEGACY_IMAGE_DIR,
  notePath,
  legacyImageDirOf,
  legacyNotePath,
} from './paths.js';

/** Rewrite every legacy image reference to the current plugin directory. */
export function upgradeImagePath(value) {
  if (typeof value !== 'string' || value === '') return value;
  let out = value.replace(/\\/gu, '/');
  if (!out.includes(LEGACY_IMAGE_DIR)) return value;
  out = out.split(LEGACY_IMAGE_DIR).join(IMAGE_DIR);
  return out;
}

/** File extensions the plugin itself ever wrote into the legacy directory. */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

/**
 * Rewrite the image references of one decoded note object in place.
 * @param {Record<string, unknown>} note
 */
function upgradeNoteObject(note) {
  if (Array.isArray(note.segments)) {
    for (const segment of note.segments) {
      if (segment === null || typeof segment !== 'object') continue;
      if (Array.isArray(segment.images)) {
        for (const image of segment.images) {
          if (image === null || typeof image !== 'object') continue;
          if (typeof image.path === 'string') image.path = upgradeImagePath(image.path);
        }
      }
    }
  }
  if (typeof note.text === 'string') note.text = upgradeImagePath(note.text);
  return note;
}

/**
 * Rewrite image references in raw note bytes, JSON or plain text.
 * @param {string} raw
 * @returns {string}
 */
export function upgradeRawNote(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return `${JSON.stringify(upgradeNoteObject(parsed), null, 2)}\n`;
    }
  } catch {
    /* A plain-text note keeps its shape; only the paths change. */
  }
  return upgradeImagePath(raw);
}

/**
 * Atomically replace one file.
 * @param {string} file
 * @param {string} payload
 */
async function writeAtomic(file, payload) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  await fs.writeFile(tmp, payload, 'utf8');
  try {
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

/** @param {string} file */
async function isFile(file) {
  try {
    const stat = await fs.stat(file);
    return stat.isFile();
  } catch {
    return false;
  }
}

/** @param {string} dir */
async function isDirectory(dir) {
  try {
    const stat = await fs.stat(dir);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Copy one workspace's legacy note and images into the plugin directory.
 *
 * @param {string} root workspace root
 * @returns {Promise<{root: string, note: 'copied' | 'kept-current' | 'absent', images: number}>}
 */
export async function migrateWorkspaceStore(root) {
  const result = { root, note: 'absent', images: 0 };
  const target = notePath(root);
  const source = legacyNotePath(root);
  if (!(await isFile(target))) {
    if (await isFile(source)) {
      const raw = await fs.readFile(source, 'utf8');
      await writeAtomic(target, upgradeRawNote(raw));
      result.note = 'copied';
    }
  } else {
    result.note = 'kept-current';
  }
  const legacyImages = legacyImageDirOf(root);
  if (await isDirectory(legacyImages)) {
    const names = await fs.readdir(legacyImages).catch(() => []);
    const dir = path.join(root, ...IMAGE_DIR.split('/'));
    await fs.mkdir(dir, { recursive: true });
    let copied = 0;
    for (const name of names) {
      // The legacy directory was plugin-owned, but never copy anything that is
      // not an image this plugin could have written itself.
      if (!IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase())) continue;
      const from = path.join(legacyImages, name);
      const to = path.join(dir, name);
      if (!(await isFile(from)) || (await isFile(to))) continue;
      try {
        await fs.copyFile(from, to);
        copied += 1;
      } catch {
        /* One unreadable image must not block the rest of the migration. */
      }
    }
    result.images = copied;
  }
  return result;
}

/**
 * In-process memo so polling routes do not re-stat every workspace on every
 * request. A migration is one-shot per process, which matches its contract:
 * only a missing target is ever written.
 * @type {Map<string, Promise<{root: string, note: string, images: number}>>}
 */
const cache = new Map();

function cacheKey(root) {
  const resolved = path.resolve(root);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Run {@link migrateWorkspaceStore} at most once per workspace per process.
 * Never throws: a workspace without legacy data (the normal case) resolves to
 * an "absent" report, and an unexpected failure is swallowed so the caller can
 * still read whatever is already in place.
 *
 * @param {string} root workspace root
 * @returns {Promise<{root: string, note: string, images: number}>}
 */
export function ensureMigrated(root) {
  if (typeof root !== 'string' || root === '') {
    return Promise.resolve({ root: '', note: 'absent', images: 0 });
  }
  const key = cacheKey(root);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const run = migrateWorkspaceStore(root).catch(() => {
    // A transient failure (a locked file, a permissions blip) must not poison
    // the memo: drop it so the next read retries the copy.
    cache.delete(key);
    return { root, note: 'absent', images: 0 };
  });
  cache.set(key, run);
  return run;
}

/** Drop the memo (tests, and after a workspace's legacy data is re-created). */
export function resetMigrationCache() {
  cache.clear();
}
