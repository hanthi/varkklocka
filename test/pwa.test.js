// Kontrollerar att PWA:n hänger ihop: att allt cachas för offline, att
// manifest och ikoner stämmer och att sökvägarna fungerar i en undermapp.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  ROOT,
  SW_PATH,
  assetFile,
  computeVersion,
  readAssets,
  readVersion,
} from '../tools/sw-assets.mjs';

const sw = readFileSync(SW_PATH, 'utf8');
const assets = readAssets(sw);
const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');

function pngSize(file) {
  const buf = readFileSync(file);
  assert.equal(buf.toString('ascii', 1, 4), 'PNG', `${file} är inte en PNG`);
  return `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`;
}

/** Lokala filer som index.html pekar på via href/src. */
function localRefs(source) {
  return [...source.matchAll(/\s(?:href|src)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((ref) => !/^(https?:|data:|#|mailto:)/.test(ref));
}

describe('service worker', () => {
  test('alla filer i ASSETS finns', () => {
    for (const asset of assets) assert.ok(existsSync(assetFile(asset)), `${asset} finns inte`);
  });

  test('alla appfiler cachas för offline', () => {
    const rootFiles = readdirSync(ROOT).filter(
      (f) => /\.(html|css|js|json)$/.test(f) && !['sw.js', 'package.json', 'package-lock.json'].includes(f),
    );
    const icons = readdirSync(join(ROOT, 'icons')).map((f) => `icons/${f}`);
    for (const file of [...rootFiles, ...icons]) {
      assert.ok(assets.includes(`./${file}`), `${file} saknas i ASSETS i sw.js`);
    }
    assert.ok(assets.includes('./'), 'startsidan ./ saknas i ASSETS');
  });

  test('alla importerade moduler cachas', () => {
    for (const file of readdirSync(ROOT).filter((f) => f.endsWith('.js') && f !== 'sw.js')) {
      const source = readFileSync(join(ROOT, file), 'utf8');
      for (const [, dep] of source.matchAll(/from '(\.\/[^']+)'/g)) {
        assert.ok(assets.includes(dep), `${file} importerar ${dep}, som saknas i ASSETS`);
      }
    }
  });

  test('inga absoluta sökvägar (fungerar i en undermapp på GitHub Pages)', () => {
    for (const asset of assets) assert.ok(asset.startsWith('./'), `${asset} ska börja med ./`);
    for (const ref of localRefs(html)) assert.ok(!ref.startsWith('/'), `index.html: ${ref} är absolut`);
  });

  test('VERSION stämmer med filernas innehåll', () => {
    assert.equal(
      readVersion(sw),
      computeVersion(assets),
      'Filerna har ändrats sedan VERSION sattes. Kör "npm run stamp" så att telefonerna får den nya versionen.',
    );
  });
});

describe('manifest', () => {
  test('grundfält för installation', () => {
    assert.equal(manifest.lang, 'sv');
    assert.ok(manifest.name);
    assert.ok(manifest.short_name && manifest.short_name.length <= 12, 'short_name ska vara kort');
    assert.equal(manifest.start_url, './');
    assert.equal(manifest.scope, './');
    assert.equal(manifest.display, 'standalone');
    assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
    assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
  });

  test('ikonerna finns, har rätt storlek och cachas', () => {
    for (const icon of manifest.icons) {
      const file = join(ROOT, icon.src);
      assert.ok(existsSync(file), `${icon.src} finns inte`);
      assert.equal(pngSize(file), icon.sizes, `${icon.src} har fel storlek`);
      assert.ok(assets.includes(`./${icon.src}`), `${icon.src} saknas i ASSETS`);
    }
    const has = (size, purpose) => manifest.icons.some((i) => i.sizes === size && i.purpose === purpose);
    assert.ok(has('192x192', 'any') && has('512x512', 'any'), 'behöver vanliga ikoner 192 och 512');
    assert.ok(has('512x512', 'maskable'), 'behöver maskable-ikon för Android');
  });
});

describe('index.html', () => {
  test('har det som krävs för hemskärmen på iPhone och Android', () => {
    assert.match(html, /<link rel="manifest" href="manifest\.json">/);
    assert.match(html, /<link rel="apple-touch-icon" href="icons\/apple-touch-icon\.png">/);
    assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
    assert.match(html, /name="viewport"[^>]*viewport-fit=cover/);
    assert.equal(pngSize(join(ROOT, 'icons/apple-touch-icon.png')), '180x180');
  });

  test('alla lokala filer som sidan använder finns och cachas', () => {
    for (const ref of localRefs(html)) {
      assert.ok(existsSync(join(ROOT, ref)), `${ref} finns inte`);
      assert.ok(assets.includes(`./${ref}`), `${ref} saknas i ASSETS`);
    }
  });

  test('registrerar service workern med relativ sökväg', () => {
    const pwa = readFileSync(join(ROOT, 'pwa.js'), 'utf8');
    assert.match(pwa, /register\('\.\/sw\.js', \{ scope: '\.\/' \}\)/);
  });
});
