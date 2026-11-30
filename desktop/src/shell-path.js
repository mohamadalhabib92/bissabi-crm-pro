const path = require('path');

/** Doit rester identique à expo.experiments.baseUrl. Le changer masquerait l'export. */
const APP_BASE_PATH = '/bissabi-crm-pro';
const APP_SCHEME = 'bissabi';
const APP_HOST = 'crm';
/**
 * Origine stable du bureau. Le CRM vit dans le localStorage de cette partition,
 * avec les mêmes clés @bissabi-crm-pro/ que le web. Ne pas renommer : une autre
 * partition ouvrirait un magasin vide sans effacer l'ancien.
 */
const DESKTOP_PARTITION = 'persist:bissabi-crm';
const START_URL = `${APP_SCHEME}://${APP_HOST}${APP_BASE_PATH}/`;

function classifyShellPath(distDir, rawPathname) {
  let pathname = rawPathname || '/';
  const query = pathname.indexOf('?');
  if (query !== -1) pathname = pathname.slice(0, query);
  const hash = pathname.indexOf('#');
  if (hash !== -1) pathname = pathname.slice(0, hash);
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return { status: 400 };
  }
  if (decoded.includes('\0')) return { status: 400 };
  if (decoded === APP_BASE_PATH || decoded === `${APP_BASE_PATH}/`) {
    return { status: 200, file: path.join(distDir, 'index.html'), spa: false };
  }
  if (!decoded.startsWith(`${APP_BASE_PATH}/`)) return { status: 404 };
  const rel = decoded.slice(APP_BASE_PATH.length + 1);
  if (!rel || rel.endsWith('/')) {
    return { status: 200, file: path.join(distDir, 'index.html'), spa: true };
  }
  const root = path.resolve(distDir);
  const file = path.resolve(root, rel);
  const relativePath = path.relative(root, file);
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) return { status: 403 };
  const asset = /\.[a-z0-9]+$/i.test(rel);
  return { status: 200, file, spa: !asset };
}

function isAppNavigation(url) {
  return url === START_URL
    || url.startsWith(START_URL)
    || url === `${APP_SCHEME}://${APP_HOST}${APP_BASE_PATH}`
    || url.startsWith(`${APP_SCHEME}://${APP_HOST}${APP_BASE_PATH}?`)
    || url.startsWith(`${APP_SCHEME}://${APP_HOST}${APP_BASE_PATH}#`);
}

module.exports = {
  APP_BASE_PATH,
  APP_SCHEME,
  APP_HOST,
  DESKTOP_PARTITION,
  START_URL,
  classifyShellPath,
  isAppNavigation,
};
