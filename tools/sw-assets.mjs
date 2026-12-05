// Hjälpfunktioner för sw.js: läser ASSETS-listan och räknar fram VERSION
// som en kontrollsumma av filerna. Används av stamp-sw.mjs och testerna.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const SW_PATH = join(ROOT, 'sw.js');

export function readAssets(source) {
  const match = /const ASSETS = \[([\s\S]*?)\];/.exec(source);
  if (!match) throw new Error('Hittade inte ASSETS i sw.js');
  return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

export function readVersion(source) {
  const match = /const VERSION = '([^']*)';/.exec(source);
  return match ? match[1] : null;
}

/** Sökväg på disk för en post i ASSETS ('./' är index.html). */
export function assetFile(asset) {
  return join(ROOT, asset === './' ? 'index.html' : asset.replace(/^\.\//, ''));
}

export function computeVersion(assets) {
  const hash = createHash('sha256');
  for (const asset of assets) {
    hash.update(asset);
    hash.update('\0');
    hash.update(readFileSync(assetFile(asset)));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}
