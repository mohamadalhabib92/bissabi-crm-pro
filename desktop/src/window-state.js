const DEFAULTS = { width: 1280, height: 840, minWidth: 800, minHeight: 600 };

function clamp(value, min, max) {
  if (!(max > 0)) return min;
  if (max < min) return max;
  return Math.min(max, Math.max(min, value));
}

function parseWindowState(text) {
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value;
  } catch {
    return null;
  }
}

function overlaps(bounds, area) {
  const overlapW = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
  const overlapH = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
  return overlapW > 80 && overlapH > 80;
}

/**
 * Bornes de fenêtre sûres. Un fichier illisible ou un écran débranché
 * recentre la fenêtre. N'efface rien d'autre que ce JSON de géométrie.
 */
function sanitizeWindowState(saved, display) {
  const area = display && display.width > 0 && display.height > 0
    ? display
    : { x: 0, y: 0, width: 1440, height: 900 };
  const width = clamp(Number(saved?.width) || DEFAULTS.width, DEFAULTS.minWidth, area.width);
  const height = clamp(Number(saved?.height) || DEFAULTS.height, DEFAULTS.minHeight, area.height);
  const x = Number(saved?.x);
  const y = Number(saved?.y);
  const visible = Number.isFinite(x) && Number.isFinite(y) && overlaps({ x, y, width, height }, area);
  return {
    width,
    height,
    minWidth: Math.min(DEFAULTS.minWidth, width),
    minHeight: Math.min(DEFAULTS.minHeight, height),
    x: visible ? x : undefined,
    y: visible ? y : undefined,
    isMaximized: visible && saved?.isMaximized === true,
    isFullScreen: visible && saved?.isFullScreen === true,
  };
}

module.exports = {
  DEFAULTS,
  parseWindowState,
  sanitizeWindowState,
};
