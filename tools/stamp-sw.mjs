// Uppdaterar VERSION i sw.js efter filernas innehåll:  npm run stamp
// Kör före varje publicering så att telefonerna hämtar den nya versionen.
import { readFileSync, writeFileSync } from 'node:fs';
import { SW_PATH, readAssets, readVersion, computeVersion } from './sw-assets.mjs';

const source = readFileSync(SW_PATH, 'utf8');
const version = computeVersion(readAssets(source));

if (readVersion(source) === version) {
  console.log(`sw.js är redan uppdaterad (VERSION ${version}).`);
} else {
  writeFileSync(SW_PATH, source.replace(/const VERSION = '[^']*';/, `const VERSION = '${version}';`));
  console.log(`sw.js: VERSION = ${version}`);
}
