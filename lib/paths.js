/**
 * dsh-notepad — storage layout.
 *
 * Everything this plugin writes lives in one plugin-owned directory under the
 * workspace so it can never be confused with DSH's own `.dsh/` files:
 *
 *   <workspace>/.dsh/dsh-notepad/notepad.json   the note
 *   <workspace>/.dsh/dsh-notepad/images/        pasted images
 *
 * 0.14 and earlier used a flatter layout (`<workspace>/.dsh/notepad.json` and
 * `<workspace>/.dsh/notepad/images/`). Those spellings stay exported as the
 * legacy constants; `lib/store-migrate.js` copies old data forward, so every
 * module reads its paths from here and never spells them out again.
 *
 * @module dsh-notepad/lib/paths
 */

import path from 'node:path';

/** Plugin-owned directory under the workspace root (POSIX spelling). */
export const PLUGIN_DIR = '.dsh/dsh-notepad';

/** Directory that holds the note file (same as {@link PLUGIN_DIR}). */
export const NOTE_DIR = PLUGIN_DIR;

/** Note file name inside {@link NOTE_DIR}. */
export const NOTE_FILE = 'notepad.json';

/** Image directory under the workspace root (POSIX spelling). */
export const IMAGE_DIR = `${PLUGIN_DIR}/images`;

/** Legacy note directory used up to 0.14 (DSH's own `.dsh/`). */
export const LEGACY_NOTE_DIR = '.dsh';

/** Legacy note file name inside {@link LEGACY_NOTE_DIR}. */
export const LEGACY_NOTE_FILE = 'notepad.json';

/** Legacy image directory used up to 0.14 (POSIX spelling). */
export const LEGACY_IMAGE_DIR = '.dsh/notepad/images';

/** Absolute directory of the note file for one workspace. */
export function noteDirOf(root) {
  return path.join(root, ...NOTE_DIR.split('/'));
}

/** Absolute path of the note file. */
export function notePath(root) {
  return path.join(root, ...NOTE_DIR.split('/'), NOTE_FILE);
}

/** Absolute plugin-owned image directory for one workspace. */
export function imageDirOf(root) {
  return path.join(root, ...IMAGE_DIR.split('/'));
}

/** Absolute path of the pre-0.15 note file. */
export function legacyNotePath(root) {
  return path.join(root, ...LEGACY_NOTE_DIR.split('/'), LEGACY_NOTE_FILE);
}

/** Absolute path of the pre-0.15 image directory. */
export function legacyImageDirOf(root) {
  return path.join(root, ...LEGACY_IMAGE_DIR.split('/'));
}
