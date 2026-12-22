// Core utilities shared by every layer: fetching with health tracking,
// HTML escaping, time formatting, geometry helpers.

export const health = new Map(); // layerId -> {status, url, lastOk, latency, count, error, attempts}
const healthListeners = new Set();
export const onHealth = (fn) => healthListeners.add(fn);
function emitHealth(id) { for (const fn of healthListeners) fn(id, health.get(id)); }

export function setHealth(id, patch) {
  const h = health.get(id) || { status: 'idle', attempts: 0 };
  Object.assign(h, patch);
  health.set(id, h);
  emitHealth(id);
}

// ---- Optional edge proxy (see proxy/README.md) ----
// Set with ?proxy=https://your-worker.workers.dev (persisted), or in the Sources tab; ?proxy= (empty) clears it.
export const proxy = { url: '', info: null, error: null };
const cleanProxy = (u) => { const s = String(u || '').trim().replace(/\/+$/, ''); try { const x = new URL(s); return /^https?:$/.test(x.protocol) ? x.href.replace(/\/+$/, '') : ''; } catch { return ''; } };
(() => {
  const q = new URLSearchParams(location.search);
  if (q.has('proxy')) { const v = cleanProxy(q.get('proxy')); v ? localStorage.setItem('osint.proxy', v) : localStorage.removeItem('osint.proxy'); }
  proxy.url = cleanProxy(localStorage.getItem('osint.proxy'));
})();
export function setProxyUrl(u) { proxy.url = cleanProxy(u); proxy.url ? localStorage.setItem('osint.proxy', proxy.url) : localStorage.removeItem('osint.proxy'); proxy.info = null; proxy.error = null; return proxy.url; }
/** Ask the proxy which feeds it can serve. Never throws. */
export async function probeProxy(timeout = 6000) {
  if (!proxy.url) { proxy.info = null; return null; }
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(`${proxy.url}/health`, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    proxy.info = await r.json(); proxy.error = null;
  } catch (err) { proxy.info = null; proxy.error = err.name === 'AbortError' ? 'timeout' : (err.message === 'Failed to fetch' ? 'unreachable / CORS' : err.message); }
  finally { clearTimeout(timer); }
  return proxy.info;
}
const viaProxy = (url) => {
  if (!proxy.info?.raw_hosts) return null;
  try { const u = new URL(url); return u.protocol === 'https:' && proxy.info.raw_hosts.includes(u.hostname) ? `${proxy.url}/v1/raw?u=${encodeURIComponent(u.href)}` : null; } catch { return null; }
};

async function timedFetch(url, { as, timeout, headers }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers });
    if (!res.ok) {
      let detail = ''; try { detail = (await res.json()).error || ''; } catch { /* not json */ }
      throw new Error(`HTTP ${res.status}${detail ? ' ' + detail : ''}`);
    }
    return as === 'text' ? await res.text() : await res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('timeout');
    if (err.message === 'Failed to fetch') throw new Error('network/CORS blocked');
    throw err;
  } finally { clearTimeout(timer); }
}

/**
 * Fetch with timeout, recording latency/errors against a layer id.
 * When a proxy is configured and serves this host, the request goes through it (cached, CORS-safe);
 * if the proxy fails the browser falls back to the provider directly.
 */
export async function fetchData(id, url, { as = 'json', timeout = 25000, headers, direct = false } = {}) {
  const t0 = performance.now();
  const h = health.get(id) || {};
  const pu = direct ? null : viaProxy(url);
  setHealth(id, { status: 'loading', url, attempts: (h.attempts || 0) + 1 });
  const ok = (data, via) => { setHealth(id, { status: 'ok', latency: Math.round(performance.now() - t0), lastOk: Date.now(), error: null, via }); return data; };
  if (pu) {
    try { return ok(await timedFetch(pu, { as, timeout, headers }), 'proxy'); }
    catch (err) { setHealth(id, { note: `proxy failed (${err.message}); fetched direct` }); }
  }
  try { return ok(await timedFetch(url, { as, timeout, headers }), direct && proxy.url && url.startsWith(proxy.url) ? 'proxy' : 'direct'); }
  catch (err) { setHealth(id, { status: 'error', error: err.message }); throw err; }
}

/** Keyed feeds that only exist on the proxy (FIRMS, ACLED, AIS, Cloudflare Radar). */
export async function proxyFetch(id, feed, pathAndQuery, opts = {}) {
  if (!proxy.url) { setHealth(id, { status: 'error', error: 'requires the OSINT proxy (Sources tab → Proxy)' }); throw new Error('requires proxy'); }
  if (proxy.info && proxy.info.feeds && !proxy.info.feeds[feed]) { setHealth(id, { status: 'error', error: `proxy has no ${feed} key configured` }); throw new Error(`${feed} not configured`); }
  return fetchData(id, `${proxy.url}${pathAndQuery}`, { ...opts, direct: true });
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
export const stripTags = (s) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/** Only allow http(s) links from external data. */
export function safeUrl(u) {
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; }
}
export const link = (u, label = 'source ↗') => { const s = safeUrl(u); return s ? `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : ''; };

export function timeAgo(t) {
  if (!t) return '—';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 0) return 'in ' + timeAgo(Date.now() - s * 1000 * -1).replace(' ago', '');
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
export const isoUTC = (t) => new Date(t).toISOString().replace('T', ' ').slice(0, 16) + 'Z';

export const fc = (features = []) => ({ type: 'FeatureCollection', features });
export const pt = (lon, lat, props) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: props });

export function normLon(lon) { return ((((lon + 180) % 360) + 360) % 360) - 180; }

/** Rough centroid of any GeoJSON geometry (mean of outer-ring vertices). */
export function centroid(geom) {
  if (!geom) return null;
  if (geom.type === 'Point') return geom.coordinates;
  let ring;
  if (geom.type === 'Polygon') ring = geom.coordinates[0];
  else if (geom.type === 'MultiPolygon') ring = geom.coordinates.reduce((a, p) => (p[0].length > a.length ? p[0] : a), []);
  else if (geom.type === 'LineString') ring = geom.coordinates;
  else return null;
  let x = 0, y = 0; for (const [a, b] of ring) { x += a; y += b; }
  return [x / ring.length, y / ring.length];
}

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function pointInGeom(p, geom) {
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  return polys.some((poly) => inRing(p, poly[0]) && !poly.slice(1).some((h) => inRing(p, h)));
}

const scriptCache = new Map();
export function loadScript(src) {
  if (!scriptCache.has(src)) {
    scriptCache.set(src, new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = () => { scriptCache.delete(src); fail(new Error('script load failed: ' + src)); };
      document.head.appendChild(s);
    }));
  }
  return scriptCache.get(src);
}

export const yesterdayUTC = () => new Date(Date.now() - 86400000).toISOString().slice(0, 10);

/** Standard circle + halo layers for a point source. */
export function pointLayers(id, { color, radius = 5, opacity = 0.85, stroke = '#0b0f14', filter } = {}) {
  const base = { source: id, ...(filter ? { filter } : {}) };
  return [
    { id: `${id}-halo`, type: 'circle', ...base, paint: { 'circle-color': color, 'circle-radius': ['*', radius, 2.2], 'circle-opacity': 0.12, 'circle-blur': 0.6 }, group: 'points' },
    { id: `${id}-pt`, type: 'circle', ...base, paint: { 'circle-color': color, 'circle-radius': radius, 'circle-opacity': opacity, 'circle-stroke-color': stroke, 'circle-stroke-width': 0.8 }, group: 'points', interactive: true },
  ];
}
