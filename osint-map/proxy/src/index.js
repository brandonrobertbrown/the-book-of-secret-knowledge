// OSINT Globe edge proxy (Cloudflare Worker).
//  - /v1/raw?u=<url>   cached GET passthrough for an explicit host allowlist (no open proxy)
//  - /v1/firms         NASA FIRMS VIIRS active fires, last 24 h, as GeoJSON   (secret FIRMS_MAP_KEY)
//  - /v1/acled         ACLED conflict/protest events as GeoJSON              (secrets ACLED_EMAIL, ACLED_PASSWORD)
//  - /v1/cfradar       Cloudflare Radar outage annotations                    (secret CF_RADAR_TOKEN)
//  - /v1/opensky       OpenSky states with OAuth client credentials           (secrets OPENSKY_CLIENT_ID/SECRET; anonymous otherwise)
//  - /v1/ais           live vessel positions from the AisHub Durable Object   (secret AISSTREAM_KEY)
//  - /health           which feeds are configured (never reveals secret values)
// Every response is cached at the edge; when an upstream fails, the last good copy is served (stale-if-error).

import { AisHub } from './ais.js';
export { AisHub };

export const VERSION = '0.2.0';

// host -> fresh TTL (seconds). Only these hosts may be fetched through /v1/raw.
export const RAW_HOSTS = {
  'earthquake.usgs.gov': 60, 'eonet.gsfc.nasa.gov': 600, 'www.gdacs.org': 600,
  'api.weather.gov': 120, 'api.rainviewer.com': 300, 'api.open-meteo.com': 600, 'air-quality-api.open-meteo.com': 1200,
  'api.gdeltproject.org': 600, 'api.ioda.inetintel.cc.gatech.edu': 300, 'opensky-network.org': 60, 'api.adsb.lol': 30,
  'api.wheretheiss.at': 4, 'celestrak.org': 7200, 'services.swpc.noaa.gov': 300, 'api.worldbank.org': 86400,
  'restcountries.com': 86400, 'raw.githubusercontent.com': 86400,
};
const STALE_SECONDS = 7 * 86400;
const MAX_BYTES = 25 * 1024 * 1024;

const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...extra } });

export function corsHeaders(req, env) {
  const origin = req.headers.get('origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes('*') || allowed.includes(origin);
  return ok ? { 'access-control-allow-origin': allowed.includes('*') ? '*' : origin, 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': 'accept, content-type', 'access-control-max-age': '86400', vary: 'origin' } : null;
}

/**
 * Cache wrapper with stale-if-error. `produce()` returns a Response (or throws).
 * Fresh copy is keyed by `key`; a long-lived stale copy by `key + #stale`.
 */
export async function cached(key, ttl, produce, ctx) {
  const cache = caches.default;
  const freshKey = new Request(`https://osint-cache.internal/${encodeURIComponent(key)}`);
  const staleKey = new Request(`https://osint-cache.internal/${encodeURIComponent(key)}%23stale`);
  const hit = await cache.match(freshKey);
  if (hit) return withHeader(hit, 'x-osint-cache', 'hit');
  try {
    const res = await produce();
    if (!res.ok) throw new Error(`upstream HTTP ${res.status}`);
    const body = await res.arrayBuffer();
    if (body.byteLength > MAX_BYTES) throw new Error('upstream response too large');
    const type = res.headers.get('content-type') || 'application/octet-stream';
    const mk = (age) => new Response(body, { headers: { 'content-type': type, 'cache-control': `public, max-age=${age}`, 'x-osint-fetched': new Date().toISOString() } });
    const put = Promise.all([cache.put(freshKey, mk(ttl)), cache.put(staleKey, mk(STALE_SECONDS))]);
    ctx?.waitUntil ? ctx.waitUntil(put) : await put;
    return withHeader(mk(ttl), 'x-osint-cache', 'miss');
  } catch (err) {
    const stale = await cache.match(staleKey);
    if (stale) return withHeader(stale, 'x-osint-cache', `stale (${redact(err).slice(0, 80)})`);
    return json({ error: redact(err) }, 502);
  }
}
/** Never echo anything that looks like a key/token in an error message. */
export const redact = (m) => String(m?.message || m).replace(/[A-Za-z0-9_\-]{20,}/g, '[redacted]').slice(0, 160);
function withHeader(res, k, v) { const r = new Response(res.body, res); r.headers.set(k, v); return r; }

// ---------- keyed feeds ----------
const tokenCache = new Map(); // name -> {token, exp}
async function oauthToken(name, url, form) {
  const t = tokenCache.get(name);
  if (t && t.exp > Date.now() + 60_000) return t.token;
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  if (!res.ok) throw new Error(`${name} auth failed: HTTP ${res.status}`);
  const d = await res.json();
  tokenCache.set(name, { token: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 });
  return d.access_token;
}

export function firmsCsvToGeoJSON(csv) {
  const lines = csv.trim().split(/\r?\n/);
  const head = lines.shift().split(',');
  const ix = (k) => head.indexOf(k);
  const [la, lo, frp, conf, date, time, sat, dn, bt] = ['latitude', 'longitude', 'frp', 'confidence', 'acq_date', 'acq_time', 'satellite', 'daynight', 'bright_ti4'].map(ix);
  if (la < 0 || lo < 0) throw new Error('unexpected FIRMS CSV header');
  const features = [];
  for (const l of lines) {
    const c = l.split(',');
    const lat = +c[la], lon = +c[lo];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const hhmm = String(c[time] || '0').padStart(4, '0');
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: {
      frp: +c[frp] || 0, conf: c[conf], t: Date.parse(`${c[date]}T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z`), sat: c[sat], dn: c[dn], bt: +c[bt] || null } });
  }
  return { type: 'FeatureCollection', features };
}

export function acledToGeoJSON(d) {
  const features = (d.data || []).map((e) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [+e.longitude, +e.latitude] }, properties: {
    id: e.event_id_cnty, date: e.event_date, type: e.event_type, sub: e.sub_event_type, a1: e.actor1, a2: e.actor2,
    country: e.country, loc: e.location, fat: +e.fatalities || 0, notes: (e.notes || '').slice(0, 600), src: e.source } }))
    .filter((f) => Number.isFinite(f.geometry.coordinates[0]) && Number.isFinite(f.geometry.coordinates[1]));
  return { type: 'FeatureCollection', features };
}

export function radarToList(d) {
  return (d.result?.annotations || []).map((a) => ({
    id: a.id, start: a.startDate, end: a.endDate || null, scope: a.scope || '', description: a.description || '',
    cause: a.outage?.outageCause || '', type: a.outage?.outageType || a.eventType || '', locations: a.locations || [],
    names: (a.locationsDetails || []).map((x) => x.name), asns: (a.asnsDetails || []).map((x) => `AS${x.asn} ${x.name || ''}`.trim()), url: a.linkedUrl || null,
  }));
}

const days = (n) => new Date(Date.now() - n * 86400e3).toISOString().slice(0, 10);
const bboxParam = (u) => {
  const b = (u.searchParams.get('bbox') || '-180,-85,180,85').split(',').map(Number);
  if (b.length !== 4 || b.some((x) => !Number.isFinite(x))) throw new Error('bad bbox');
  const [w, s, e, n] = b; return [Math.max(-180, w), Math.max(-85, s), Math.min(180, e), Math.min(85, n)];
};

async function route(req, env, ctx) {
  const u = new URL(req.url);
  const p = u.pathname.replace(/\/+$/, '') || '/';

  if (p === '/' || p === '/health') {
    return json({ ok: true, version: VERSION, feeds: {
      raw: true, firms: !!env.FIRMS_MAP_KEY, acled: !!(env.ACLED_EMAIL && env.ACLED_PASSWORD), cfradar: !!env.CF_RADAR_TOKEN,
      opensky_auth: !!(env.OPENSKY_CLIENT_ID && env.OPENSKY_CLIENT_SECRET), ais: !!(env.AISSTREAM_KEY && env.AIS_HUB) },
      raw_hosts: Object.keys(RAW_HOSTS) });
  }

  if (p === '/v1/raw') {
    let target;
    try { target = new URL(u.searchParams.get('u') || ''); } catch { return json({ error: 'u must be an absolute URL' }, 400); }
    const ttl = RAW_HOSTS[target.hostname];
    if (target.protocol !== 'https:' || ttl == null || target.username || target.port) return json({ error: `host not allowed: ${target.hostname}` }, 403);
    return cached(`raw:${target.href}`, ttl, () => fetch(target.href, { headers: { accept: req.headers.get('accept') || '*/*', 'user-agent': 'osint-globe-proxy/0.2 (+https://github.com)' }, cf: { cacheTtl: ttl } }), ctx);
  }

  if (p === '/v1/firms') {
    if (!env.FIRMS_MAP_KEY) return json({ error: 'FIRMS_MAP_KEY not configured' }, 501);
    const src = ['VIIRS_NOAA20_NRT', 'VIIRS_SNPP_NRT', 'MODIS_NRT'].includes(u.searchParams.get('src')) ? u.searchParams.get('src') : 'VIIRS_NOAA20_NRT';
    return cached(`firms:${src}`, 900, async () => {
      const r = await fetch(`https://firms.modaps.eosdis.nasa.gov/api/area/csv/${env.FIRMS_MAP_KEY}/${src}/world/1`);
      if (!r.ok) throw new Error(`FIRMS HTTP ${r.status}`);
      return json(firmsCsvToGeoJSON(await r.text()));
    }, ctx);
  }

  if (p === '/v1/acled') {
    if (!env.ACLED_EMAIL || !env.ACLED_PASSWORD) return json({ error: 'ACLED credentials not configured' }, 501);
    const n = Math.min(90, Math.max(1, parseInt(u.searchParams.get('days') || '30', 10) || 30));
    return cached(`acled:${n}:${days(0)}`, 3600, async () => {
      const token = await oauthToken('acled', 'https://acleddata.com/oauth/token', { username: env.ACLED_EMAIL, password: env.ACLED_PASSWORD, grant_type: 'password', client_id: 'acled', scope: 'authenticated' });
      const fields = 'event_id_cnty|event_date|event_type|sub_event_type|actor1|actor2|country|location|latitude|longitude|fatalities|notes|source';
      const r = await fetch(`https://acleddata.com/api/acled/read?_format=json&event_date=${days(n)}|${days(0)}&event_date_where=BETWEEN&fields=${fields}&limit=20000`, { headers: { authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(`ACLED HTTP ${r.status}`);
      return json(acledToGeoJSON(await r.json()));
    }, ctx);
  }

  if (p === '/v1/cfradar') {
    if (!env.CF_RADAR_TOKEN) return json({ error: 'CF_RADAR_TOKEN not configured' }, 501);
    return cached('cfradar:7d', 900, async () => {
      const r = await fetch('https://api.cloudflare.com/client/v4/radar/annotations/outages?dateRange=7d&limit=200&format=json', { headers: { authorization: `Bearer ${env.CF_RADAR_TOKEN}` } });
      if (!r.ok) throw new Error(`Cloudflare Radar HTTP ${r.status}`);
      return json({ outages: radarToList(await r.json()) });
    }, ctx);
  }

  if (p === '/v1/opensky') {
    const [w, s, e, n] = bboxParam(u).map((x) => Math.round(x * 2) / 2); // round so nearby views share a cache entry
    const whole = (e - w) * (n - s) > 20000;
    const q = whole ? '' : `?lamin=${s}&lomin=${w}&lamax=${n}&lomax=${e}`;
    return cached(`opensky:${q}`, 30, async () => {
      const headers = {};
      if (env.OPENSKY_CLIENT_ID && env.OPENSKY_CLIENT_SECRET) {
        headers.authorization = `Bearer ${await oauthToken('opensky', 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token', { grant_type: 'client_credentials', client_id: env.OPENSKY_CLIENT_ID, client_secret: env.OPENSKY_CLIENT_SECRET })}`;
      }
      return fetch(`https://opensky-network.org/api/states/all${q}`, { headers });
    }, ctx);
  }

  if (p === '/v1/ais') {
    if (!env.AISSTREAM_KEY || !env.AIS_HUB) return json({ error: 'AISSTREAM_KEY not configured' }, 501);
    const bbox = bboxParam(u);
    const stub = env.AIS_HUB.get(env.AIS_HUB.idFromName('global'));
    return stub.fetch(`https://ais.internal/snapshot?bbox=${bbox.join(',')}`);
  }

  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(req, env, ctx) {
    const cors = corsHeaders(req, env);
    if (!cors) return json({ error: 'origin not allowed' }, 403);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405, cors);
    let res;
    try { res = await route(req, env, ctx); } catch (err) { res = json({ error: redact(err) }, 400); }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};
