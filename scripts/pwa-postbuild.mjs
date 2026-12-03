// Post-traitement de l'export web (npx expo export -p web) pour en faire une PWA installable :
//  - génère dist/sw.js (coquille hors-ligne : fichiers statiques seulement)
//  - copie index.html -> 404.html (routage SPA sur GitHub Pages)
//  - ajoute .nojekyll (GitHub Pages ignore sinon le dossier _expo)
//
// Le worker ne touche jamais au CRM : pas de localStorage, pas d'IndexedDB,
// pas de cache des réponses hors coquille (factures, clés @bissabi-crm-pro/).
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHELL = /\.(html|js|css|json|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|txt|wasm)$/i;

export function isShellAsset(rel) {
  if (/(^|\/)(sw\.js|404\.html|metadata\.json|\.nojekyll)$/.test(rel)) return false;
  if (rel.endsWith('.map')) return false;
  return SHELL.test(rel);
}

export function renderServiceWorker({ slug, base, version, urls }) {
  const cache = `${slug}-${version}`;
  return `/* Service worker généré par scripts/pwa-postbuild.mjs — coquille ${version} */
/* Coquille statique uniquement. N'accède pas au stockage métier du navigateur. */
const CACHE = ${JSON.stringify(cache)};
const PREFIX = ${JSON.stringify(`${slug}-`)};
const BASE = ${JSON.stringify(base)};
const PRECACHE = ${JSON.stringify(urls)};
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.headers.has('range')) return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
  const shellDoc = url.pathname === BASE || url.pathname === BASE + '/' || url.pathname === BASE + '/index.html';
  if (req.mode === 'navigate' || ((req.headers.get('accept') || '').includes('text/html'))) {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        const type = res.headers.get('content-type') || '';
        if (res.ok && shellDoc && type.includes('text/html')) {
          const copy = res.clone();
          const cache = await caches.open(CACHE);
          await cache.put(BASE + '/index.html', copy);
        }
        return res;
      } catch (e) {
        const exact = await caches.match(req);
        if (exact) return exact;
        if (url.pathname === BASE || url.pathname.startsWith(BASE + '/')) {
          const shell = await caches.match(BASE + '/index.html') || await caches.match(BASE + '/');
          if (shell) return shell;
        }
        return new Response('Bissabi CRM Pro est hors ligne.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
    })());
    return;
  }
  event.respondWith((async () => {
    const hit = await caches.match(req);
    if (hit) return hit;
    return fetch(req);
  })());
});
`;
}

function walk(dir, dist, out) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, dist, out);
    else out.push(relative(dist, p).split('\\').join('/'));
  }
}

export function buildServiceWorker(dist, appJsonPath) {
  if (!existsSync(join(dist, 'index.html'))) {
    throw new Error('dist/index.html introuvable — lancez d’abord `npx expo export -p web`.');
  }
  const app = JSON.parse(readFileSync(appJsonPath, 'utf8')).expo;
  const base = (app.experiments?.baseUrl ?? '').replace(/\/$/, '');
  const files = [];
  walk(dist, dist, files);
  const precache = files.filter(isShellAsset);
  const hash = createHash('sha256');
  for (const file of precache) hash.update(file).update(readFileSync(join(dist, file)));
  const version = hash.digest('hex').slice(0, 12);
  const urls = [base + '/', ...precache.map((file) => `${base}/${file}`)];
  const sw = renderServiceWorker({ slug: app.slug, base, version, urls });
  writeFileSync(join(dist, 'sw.js'), sw);
  copyFileSync(join(dist, 'index.html'), join(dist, '404.html'));
  writeFileSync(join(dist, '.nojekyll'), '');
  return { version, count: precache.length, base };
}

const invoked = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const root = process.cwd();
  try {
    const result = buildServiceWorker(join(root, 'dist'), join(root, 'app.json'));
    console.log(`PWA prête : ${result.count} fichiers pré-cachés (version ${result.version}), base « ${result.base || '/'} ».`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
