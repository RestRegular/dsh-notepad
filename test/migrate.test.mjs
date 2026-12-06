/**
 * dsh-notepad — storage migration tests.
 *
 * 0.14 and earlier wrote `<workspace>/.dsh/notepad.json` and
 * `<workspace>/.dsh/notepad/images/`; 0.15 owns `<workspace>/.dsh/dsh-notepad/`.
 * These tests pin the one-shot copy: old data keeps working, nothing is
 * deleted, the copy never overwrites a newer file, and image references move
 * with the files.
 *
 * Run: node test/migrate.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { deleteStoredImage, imageDirOf, saveClipboardImage } from '../lib/image-store.js';
import { notePath, readNote, writeNote } from '../lib/note-store.js';
import { ensureMigrated, resetMigrationCache, upgradeImagePath } from '../lib/store-migrate.js';

const PNG_BASE64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]).toString('base64');

async function workspace(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-notepad-migrate-'));
  t.after(() => {
    resetMigrationCache();
    return rm(root, { recursive: true, force: true });
  });
  resetMigrationCache();
  return root;
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

const legacyNote = (root) => path.join(root, '.dsh', 'notepad.json');
const legacyImages = (root) => path.join(root, '.dsh', 'notepad', 'images');

test('a legacy note is copied into the plugin directory on read', async (t) => {
  const root = await workspace(t);
  await mkdir(path.dirname(legacyNote(root)), { recursive: true });
  await writeFile(legacyNote(root), JSON.stringify({
    version: 5,
    segments: [
      { id: 'a', text: '旧笔记' },
      { id: 'b', text: '带图', images: [{ path: '.dsh/notepad/images/shot.png', name: 'shot.png' }] },
    ],
    text: '旧笔记\n\n带图\n![shot.png](.dsh/notepad/images/shot.png)',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }), 'utf8');

  const note = await readNote(root);
  assert.deepEqual(note.segments.map((segment) => segment.text), ['旧笔记', '带图']);
  assert.deepEqual(note.segments[1].images, [
    { path: '.dsh/dsh-notepad/images/shot.png', name: 'shot.png' },
  ], 'image references are rewritten to the current plugin directory');

  const migrated = JSON.parse(await readFile(notePath(root), 'utf8'));
  assert.equal(migrated.segments[1].images[0].path, '.dsh/dsh-notepad/images/shot.png');
  assert.ok(migrated.text.includes('.dsh/dsh-notepad/images/shot.png'), 'the merged body follows the new paths');
  assert.ok(await exists(legacyNote(root)), 'the old note stays as a backup');
});

test('legacy images are copied and the old directory is kept', async (t) => {
  const root = await workspace(t);
  await mkdir(legacyImages(root), { recursive: true });
  await writeFile(path.join(legacyImages(root), 'pixel.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(path.join(legacyImages(root), 'notes.txt'), 'not an image', 'utf8');

  const report = await ensureMigrated(root);
  assert.equal(report.images, 1, 'only image files are copied');

  const copied = path.join(imageDirOf(root), 'pixel.png');
  assert.ok(await exists(copied), 'the image lands in the plugin directory');
  assert.ok(await exists(path.join(legacyImages(root), 'pixel.png')), 'the legacy file is not removed');
});

test('a version 1 legacy note is migrated and still reads as one segment', async (t) => {
  const root = await workspace(t);
  await mkdir(path.dirname(legacyNote(root)), { recursive: true });
  await writeFile(legacyNote(root), JSON.stringify({
    version: 1,
    text: '很久以前的笔记',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }), 'utf8');

  const note = await readNote(root);
  assert.equal(note.version, 1);
  assert.deepEqual(note.segments.map((segment) => segment.text), ['很久以前的笔记']);
  const migrated = JSON.parse(await readFile(notePath(root), 'utf8'));
  assert.equal(migrated.version, 1, 'the file keeps its own version; the reader migrates it');
});

test('a hand-edited plain-text legacy note survives the move', async (t) => {
  const root = await workspace(t);
  await mkdir(path.dirname(legacyNote(root)), { recursive: true });
  await writeFile(legacyNote(root), '手写的纯文本\n第二行\n', 'utf8');

  const note = await readNote(root);
  assert.equal(note.segments.length, 1);
  assert.equal(note.segments[0].text, '手写的纯文本\n第二行\n');
  assert.equal(await readFile(notePath(root), 'utf8'), '手写的纯文本\n第二行\n');
});

test('the migration never overwrites a note that already exists', async (t) => {
  const root = await workspace(t);
  await writeNote(root, [{ id: 'new', text: '新笔记' }]);
  await mkdir(path.dirname(legacyNote(root)), { recursive: true });
  await writeFile(legacyNote(root), JSON.stringify({ version: 5, segments: [{ id: 'old', text: '旧笔记' }] }), 'utf8');

  resetMigrationCache();
  const report = await ensureMigrated(root);
  assert.equal(report.note, 'kept-current');
  const note = await readNote(root);
  assert.deepEqual(note.segments.map((segment) => segment.text), ['新笔记']);
});

test('a second migration pass is a no-op', async (t) => {
  const root = await workspace(t);
  await mkdir(path.dirname(legacyNote(root)), { recursive: true });
  await writeFile(legacyNote(root), JSON.stringify({ version: 5, segments: [{ id: 'a', text: '旧' }] }), 'utf8');

  await readNote(root);
  // Simulate an edit after the first migration, then re-run it.
  await writeNote(root, [{ id: 'a', text: '改过' }]);
  resetMigrationCache();
  await ensureMigrated(root);
  const note = await readNote(root);
  assert.deepEqual(note.segments.map((segment) => segment.text), ['改过']);
});

test('a workspace without legacy data reports nothing to migrate', async (t) => {
  const root = await workspace(t);
  const report = await ensureMigrated(root);
  assert.deepEqual(report, { root, note: 'absent', images: 0 });
  assert.equal(await exists(path.join(root, '.dsh', 'dsh-notepad')), false, 'no directory is created for an empty workspace');
});

test('deleting an image through a legacy path removes both copies', async (t) => {
  const root = await workspace(t);
  await mkdir(legacyImages(root), { recursive: true });
  await writeFile(path.join(legacyImages(root), 'old.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await ensureMigrated(root);
  assert.ok(await exists(path.join(imageDirOf(root), 'old.png')));

  const result = await deleteStoredImage(root, '.dsh/notepad/images/old.png');
  assert.equal(result.deleted, true);
  assert.equal(await exists(path.join(imageDirOf(root), 'old.png')), false, 'the migrated copy is gone');
  assert.equal(await exists(path.join(legacyImages(root), 'old.png')), false, 'the legacy copy is gone too');
});

test('deleting an image still refuses paths outside both plugin directories', async (t) => {
  const root = await workspace(t);
  await writeFile(path.join(root, 'secret.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await assert.rejects(
    () => deleteStoredImage(root, 'secret.png'),
    (error) => error.code === 'not-owned',
  );
  await assert.rejects(
    () => deleteStoredImage(root, '.dsh/notepad.json'),
    (error) => error.code === 'not-owned',
  );
});

test('new images are written into the plugin directory and leave legacy data alone', async (t) => {
  const root = await workspace(t);
  await mkdir(legacyImages(root), { recursive: true });
  await writeFile(path.join(legacyImages(root), 'old.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const saved = await saveClipboardImage(root, { name: 'new.png', mime: 'image/png', data: PNG_BASE64 });
  assert.match(saved.path, /^\.dsh\/dsh-notepad\/images\//u);
  assert.ok(await exists(path.join(root, ...saved.path.split('/'))));
  const stored = await readdir(imageDirOf(root));
  assert.deepEqual(stored.sort(), ['old.png', saved.path.split('/').at(-1)].sort());
  assert.ok(await exists(path.join(legacyImages(root), 'old.png')), 'legacy files survive a new upload');
});

test('upgradeImagePath only touches the plugin-owned legacy directory', () => {
  assert.equal(
    upgradeImagePath('.dsh/notepad/images/a.png'),
    '.dsh/dsh-notepad/images/a.png',
  );
  assert.equal(
    upgradeImagePath('.dsh\\notepad\\images\\a.png'),
    '.dsh/dsh-notepad/images/a.png',
  );
  assert.equal(upgradeImagePath('.dsh/dsh-notepad/images/a.png'), '.dsh/dsh-notepad/images/a.png');
  assert.equal(upgradeImagePath('pics/a.png'), 'pics/a.png');
  assert.equal(upgradeImagePath('C:/tmp/a.png'), 'C:/tmp/a.png');
  assert.equal(upgradeImagePath('.dsh/canon-keeper/entries/a.json'), '.dsh/canon-keeper/entries/a.json');
});
