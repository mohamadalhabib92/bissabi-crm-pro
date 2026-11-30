import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderServiceWorker } from '../scripts/pwa-postbuild.mjs';

const require = createRequire(import.meta.url);
const root = join(import.meta.dirname, '..');
const shell = require('../desktop/src/shell-path.js') as {
  APP_BASE_PATH: string;
  DESKTOP_PARTITION: string;
  START_URL: string;
  classifyShellPath: (dist: string, pathname: string) => { status: number; file?: string; spa?: boolean };
  isAppNavigation: (url: string) => boolean;
};
const windowState = require('../desktop/src/window-state.js') as {
  parseWindowState: (text: string) => Record<string, unknown> | null;
  sanitizeWindowState: (saved: Record<string, unknown> | null, display?: { x: number; y: number; width: number; height: number }) => {
    width: number;
    height: number;
    x?: number;
    y?: number;
    isMaximized: boolean;
    isFullScreen: boolean;
  };
};
const menu = require('../desktop/src/menu.js') as { menuTemplate: () => { role: string }[] };
const signing = require('../desktop/scripts/build-mac.js') as {
  signingPlan: (env: Record<string, string | undefined>) => {
    sign: boolean;
    notarize: boolean;
    notes: { certificateMissing: boolean; passwordMissing: boolean; notarizeBlockedWithoutCert: boolean };
  };
  overlayFor: (plan: { sign: boolean; notarize: boolean }) => { mac: { identity?: null; hardenedRuntime: boolean; notarize: boolean } };
};

function read(rel: string) {
  return readFileSync(join(root, rel), 'utf8');
}

test('PWA installable : manifeste, icônes Dock, métadonnées Apple', () => {
  const manifest = JSON.parse(read('public/manifest.json')) as {
    id: string;
    start_url: string;
    scope: string;
    display: string;
    icons: { src: string; sizes: string; purpose?: string }[];
  };
  const app = JSON.parse(read('app.json')) as {
    expo: {
      version: string;
      orientation: string;
      ios: { supportsTablet: boolean; bundleIdentifier: string };
      experiments: { baseUrl: string };
      web: { output: string };
    };
  };
  assert.equal(app.expo.experiments.baseUrl, '/bissabi-crm-pro');
  assert.equal(app.expo.ios.bundleIdentifier, 'com.vibecode.bissabicrmpro-h7qq2g');
  assert.equal(app.expo.ios.supportsTablet, true);
  assert.equal(app.expo.orientation, 'portrait');
  assert.equal(app.expo.web.output, 'single');
  assert.equal(manifest.id, '/bissabi-crm-pro/');
  assert.equal(manifest.start_url, '/bissabi-crm-pro/');
  assert.equal(manifest.scope, '/bissabi-crm-pro/');
  assert.equal(manifest.display, 'standalone');
  for (const size of ['192x192', '512x512', '1024x1024']) {
    assert.ok(manifest.icons.some((icon) => icon.sizes === size && icon.purpose === 'any' && icon.src.includes(size.slice(0, size.indexOf('x')))));
  }
  assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable'));
  const html = read('public/index.html');
  assert.match(html, /apple-mobile-web-app-capable" content="yes"/);
  assert.match(html, /rel="manifest" href="\/bissabi-crm-pro\/manifest.json"/);
  assert.match(html, /apple-touch-icon" sizes="1024x1024"/);
  assert.match(html, /location\.protocol === 'https:'/);
  assert.match(read('src/lib/storage.ts'), /export const STORAGE_PREFIX = '@bissabi-crm-pro\/';/);
  assert.equal(JSON.parse(read('package.json')).version, app.expo.version);
  assert.equal(JSON.parse(read('desktop/package.json')).version, app.expo.version);
});

test('service worker : coquille statique, aucune écriture métier', () => {
  const sw = renderServiceWorker({
    slug: 'bissabi-crm-pro',
    base: '/bissabi-crm-pro',
    version: 'abc123def456',
    urls: ['/bissabi-crm-pro/', '/bissabi-crm-pro/index.html'],
  });
  assert.match(sw, /if \(req\.method !== 'GET'\) return;/);
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.match(sw, /k\.startsWith\(PREFIX\) && k !== CACHE/);
  assert.match(sw, /cache\.put\(BASE \+ '\/index\.html'/);
  assert.doesNotMatch(sw, /localStorage|sessionStorage|indexedDB|clearStorage|@bissabi-crm-pro/);
  assert.doesNotMatch(sw, /cache\.put\(req/);
  assert.doesNotMatch(sw, /caches\.delete\((?!k\))/);
});

test('coquille bureau : baseUrl inchangé, pas de traversée, pas d’effacement', () => {
  assert.equal(shell.APP_BASE_PATH, '/bissabi-crm-pro');
  assert.equal(shell.DESKTOP_PARTITION, 'persist:bissabi-crm');
  assert.equal(shell.isAppNavigation(shell.START_URL), true);
  assert.equal(shell.isAppNavigation('https://example.com/'), false);
  const rootHtml = shell.classifyShellPath('/tmp/dist', '/bissabi-crm-pro/');
  assert.equal(rootHtml.status, 200);
  assert.equal(rootHtml.spa, false);
  assert.ok(rootHtml.file?.endsWith(`${join('dist', 'index.html')}`) || rootHtml.file?.endsWith('index.html'));
  const route = shell.classifyShellPath('/tmp/dist', '/bissabi-crm-pro/invoice/fa-1');
  assert.equal(route.spa, true);
  const asset = shell.classifyShellPath('/tmp/dist', '/bissabi-crm-pro/_expo/app.js');
  assert.equal(asset.spa, false);
  assert.equal(shell.classifyShellPath('/tmp/dist', '/etc/passwd').status, 404);
  assert.equal(shell.classifyShellPath('/tmp/dist', '/bissabi-crm-pro/../../etc/passwd').status, 403);
  assert.equal(shell.classifyShellPath('/tmp/dist', '/bissabi-crm-pro/%2e%2e/%2e%2e/etc/passwd').status, 403);
  assert.equal(shell.classifyShellPath('/tmp/dist', '/bissabi-crm-pro/%').status, 400);
  const main = read('desktop/src/main.js');
  assert.doesNotMatch(main, /clearStorageData|localStorage\.|webSecurity:\s*false|sessionStorage/);
  assert.match(main, /sandbox:\s*false/);
  const roles = menu.menuTemplate().map((item) => item.role);
  assert.deepEqual(roles, ['appMenu', 'fileMenu', 'editMenu', 'viewMenu', 'windowMenu']);
});

test('géométrie de fenêtre : écran perdu ou JSON cassé ne déplace pas les données', () => {
  assert.equal(windowState.parseWindowState('{'), null);
  assert.equal(windowState.parseWindowState('[]'), null);
  const kept = windowState.sanitizeWindowState({ x: 40, y: 50, width: 1100, height: 700 }, { x: 0, y: 0, width: 1440, height: 900 });
  assert.equal(kept.x, 40);
  assert.equal(kept.y, 50);
  assert.equal(kept.width, 1100);
  const lost = windowState.sanitizeWindowState({ x: 4000, y: 50, width: 1100, height: 700, isMaximized: true, isFullScreen: true }, { x: 0, y: 0, width: 1440, height: 900 });
  assert.equal(lost.x, undefined);
  assert.equal(lost.isMaximized, false);
  assert.equal(lost.isFullScreen, false);
  const clamped = windowState.sanitizeWindowState({ width: 5000, height: 5000 }, { x: 0, y: 0, width: 1200, height: 800 });
  assert.equal(clamped.width, 1200);
  assert.equal(clamped.height, 800);
});

test('signature macOS : rien n’est inventé', () => {
  const absent = signing.signingPlan({});
  assert.equal(absent.sign, false);
  assert.equal(absent.notarize, false);
  assert.equal(absent.notes.certificateMissing, true);
  assert.equal(signing.overlayFor(absent).mac.identity, null);
  assert.equal(signing.overlayFor(absent).mac.hardenedRuntime, false);
  assert.equal(signing.overlayFor(absent).mac.notarize, false);
  const blocked = signing.signingPlan({
    APPLE_ID: 'person@example.com',
    APPLE_APP_SPECIFIC_PASSWORD: 'app-password',
    APPLE_TEAM_ID: 'TEAMID',
  });
  assert.equal(blocked.sign, false);
  assert.equal(blocked.notarize, false);
  assert.equal(blocked.notes.notarizeBlockedWithoutCert, true);
  const ready = signing.signingPlan({
    CSC_LINK: 'file:///tmp/dev-id.p12',
    CSC_KEY_PASSWORD: 'secret',
    APPLE_API_KEY: 'key',
    APPLE_API_KEY_ID: 'KEYID',
    APPLE_API_ISSUER: 'issuer',
  });
  assert.equal(ready.sign, true);
  assert.equal(ready.notarize, true);
  assert.equal(signing.overlayFor(ready).mac.identity, undefined);
  assert.equal(signing.overlayFor(ready).mac.hardenedRuntime, true);
  const linkOnly = signing.signingPlan({ CSC_LINK: 'file:///tmp/dev-id.p12' });
  assert.equal(linkOnly.sign, true);
  assert.equal(linkOnly.notes.passwordMissing, true);
  assert.doesNotMatch(read('desktop/scripts/build-mac.js'), /BEGIN CERTIFICATE|APPLE_APP_SPECIFIC_PASSWORD\s*=\s*['"][^'"]+['"]/);
  const builder = read('desktop/electron-builder.yml');
  assert.match(builder, /arch: universal/);
  assert.match(builder, /target: dmg/);
  assert.match(builder, /target: zip/);
  assert.match(read('desktop/scripts/build-mac.js'), /--universal/);
  assert.match(read('desktop/scripts/build-mac.js'), /-c\.mac\.identity=null/);
  assert.doesNotMatch(read('desktop/scripts/build-mac.js'), /['"]--config['"]/);
});

test('le workflow macOS est manuel et ne déploie pas Pages', () => {
  const pages = read('.github/workflows/pages.yml');
  assert.match(pages, /branches:\s*\[main\]/);
  assert.doesNotMatch(pages, /release\/next/);
  const mac = read('.github/workflows/build-macos-universal.yml');
  assert.match(mac, /workflow_dispatch/);
  assert.doesNotMatch(mac, /^\s*push:/m);
  assert.doesNotMatch(mac, /pull_request:/);
  assert.doesNotMatch(mac, /deploy-pages|github-pages|eas build|supabase/);
  assert.match(mac, /runs-on: macos-latest/);
  assert.match(mac, /lipo -archs/);
  assert.match(mac, /x86_64/);
  assert.match(mac, /arm64/);
  const eas = JSON.parse(read('eas.json')) as { submit: { production: { ios: { ascAppId: string; appleTeamId: string } } } };
  assert.equal(eas.submit.production.ios.ascAppId, '6805133419');
  assert.equal(eas.submit.production.ios.appleTeamId, 'Y9XF9RY2BU');
  for (const file of [
    'desktop/src/main.js',
    'desktop/src/menu.js',
    'desktop/src/shell-path.js',
    'desktop/src/window-state.js',
    'desktop/scripts/build-mac.js',
    'scripts/pwa-postbuild.mjs',
  ]) {
    const checked = spawnSync(process.execPath, ['--check', join(root, file)], { encoding: 'utf8' });
    assert.equal(checked.status, 0, checked.stderr);
  }
});
