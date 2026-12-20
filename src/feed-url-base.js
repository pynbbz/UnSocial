/**
 * Optional public/LAN base URL for feed self-links and discovery URLs.
 * When unset, callers use http://localhost:<serverPort> (legacy behaviour).
 */

function normalizeFeedPublicBaseUrlInput(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s) return '';
  let candidate = s.replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(candidate)) candidate = `http://${candidate}`;
  try {
    const u = new URL(candidate);
    if (!u.host || (u.protocol !== 'http:' && u.protocol !== 'https:')) return '';
    return `${u.protocol}//${u.host}`;
  } catch {
    return '';
  }
}

function resolveFeedBaseUrl(store) {
  const port = (store && store.get('serverPort')) || 3845;
  const custom = normalizeFeedPublicBaseUrlInput((store && store.get('feedPublicBaseUrl')) || '');
  if (!custom) return `http://localhost:${port}`;
  return custom;
}

module.exports = { normalizeFeedPublicBaseUrlInput, resolveFeedBaseUrl };
