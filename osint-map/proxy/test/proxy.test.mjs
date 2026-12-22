// Unit tests for the edge proxy, run in plain Node (node --test test/).
// Cloudflare's caches.default and outbound fetch are replaced with in-memory fakes.
import test from 'node:test';
import assert from 'node:assert/strict';

// ---- fakes ----
const store = new Map();
globalThis.caches = { default: {
  async match(req) { const r = store.get(req.url); return r ? r.clone() : undefined; },
  async put(req, res) { store.set(req.url, res.clone()); },
} };
let calls = [];
let routes = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push({ url: u, init });
  for (const [re, fn] of routes) if (re.test(u)) return fn(u, init);
  throw new Error(`unrouted upstream ${u}`);
};
const ok = (body, type = 'application/json') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { headers: { 'content-type': type } });
const reset = () => { store.clear(); calls = []; routes = []; };

const { default: worker, firmsCsvToGeoJSON, acledToGeoJSON, radarToList, RAW_HOSTS, redact } = await import('../src/index.js');
const { applyMessage, snapshot, snapBox, AisHub } = await import('../src/ais.js');

const ctx = { waitUntil: (p) => p };
const SECRETS = { FIRMS_MAP_KEY: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', ACLED_EMAIL: 'x@example.org', ACLED_PASSWORD: 'pw-SECRET-value-123456', CF_RADAR_TOKEN: 'cfTOKENabcdefghijklmnopqrstuv', OPENSKY_CLIENT_ID: 'cid', OPENSKY_CLIENT_SECRET: 'csecret-0123456789abcdefghij' };
const call = (path, env = {}, headers = {}) => worker.fetch(new Request(`https://proxy.test${path}`, { headers: { origin: 'https://map.example', ...headers } }), env, ctx);

test('health lists configured feeds and never echoes secret values', async () => {
  reset();
  const r = await call('/health', SECRETS);
  const text = await r.text();
  const d = JSON.parse(text);
  assert.equal(d.ok, true);
  assert.deepEqual(d.feeds, { raw: true, firms: true, acled: true, cfradar: true, opensky_auth: true, ais: false });
  for (const v of Object.values(SECRETS)) assert.ok(!text.includes(v), 'secret leaked in /health');
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
});

test('raw passthrough: allowlisted host is cached, second call does not hit upstream', async () => {
  reset();
  routes.push([/earthquake\.usgs\.gov/, () => ok({ type: 'FeatureCollection', features: [1] })]);
  const target = encodeURIComponent('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson');
  const a = await call(`/v1/raw?u=${target}`);
  assert.equal(a.status, 200); assert.equal(a.headers.get('x-osint-cache'), 'miss');
  const b = await call(`/v1/raw?u=${target}`);
  assert.equal(b.headers.get('x-osint-cache'), 'hit');
  assert.deepEqual(await b.json(), { type: 'FeatureCollection', features: [1] });
  assert.equal(calls.length, 1);
});

test('raw passthrough refuses hosts off the allowlist, http, ports and credentials', async () => {
  reset();
  for (const u of ['https://evil.example/x', 'http://earthquake.usgs.gov/x', 'https://earthquake.usgs.gov:8443/x', 'https://user:pw@earthquake.usgs.gov/x', 'https://169.254.169.254/latest/meta-data']) {
    const r = await call(`/v1/raw?u=${encodeURIComponent(u)}`);
    assert.equal(r.status, 403, u);
  }
  assert.equal((await call('/v1/raw?u=not-a-url')).status, 400);
  assert.equal(calls.length, 0);
  assert.ok(!('localhost' in RAW_HOSTS));
});

test('stale-if-error: serves last good copy when upstream fails', async () => {
  reset();
  let up = true;
  routes.push([/eonet/, () => (up ? ok({ events: [{ id: 'E1' }] }) : new Response('boom', { status: 503 }))]);
  const t = encodeURIComponent('https://eonet.gsfc.nasa.gov/api/v3/events');
  await call(`/v1/raw?u=${t}`);
  for (const k of [...store.keys()]) if (!k.endsWith('%23stale')) store.delete(k); // fresh copy expired
  up = false;
  const r = await call(`/v1/raw?u=${t}`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('x-osint-cache'), /^stale/);
  assert.deepEqual(await r.json(), { events: [{ id: 'E1' }] });
});

test('upstream failure with no cache gives 502 and redacts key-like strings', async () => {
  reset();
  routes.push([/firms/, (u) => { throw new Error(`connect failed for ${u}`); }]);
  const r = await call('/v1/firms', SECRETS);
  assert.equal(r.status, 502);
  const t = await r.text();
  assert.ok(!t.includes(SECRETS.FIRMS_MAP_KEY), 'FIRMS key leaked in error');
  assert.match(t, /redacted/);
  assert.equal(redact('token abcdefghijklmnopqrstuvwxyz123 end'), 'token [redacted] end');
});

test('FIRMS CSV becomes GeoJSON with UTC timestamps', async () => {
  const csv = 'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight\n-33.4,150.5,350.2,0.4,0.4,2026-12-21,0342,N20,VIIRS,h,2.0NRT,290.1,85.3,D\nbad,row\n';
  const g = firmsCsvToGeoJSON(csv);
  assert.equal(g.features.length, 1);
  assert.deepEqual(g.features[0].geometry.coordinates, [150.5, -33.4]);
  assert.equal(g.features[0].properties.frp, 85.3);
  assert.equal(g.features[0].properties.t, Date.parse('2026-12-21T03:42:00Z'));
  reset();
  routes.push([/firms\.modaps/, () => ok(csv, 'text/csv')]);
  const r = await call('/v1/firms', SECRETS);
  assert.equal((await r.json()).features.length, 1);
  assert.ok(calls[0].url.includes(SECRETS.FIRMS_MAP_KEY), 'key is added server-side');
  assert.equal((await call('/v1/firms', {})).status, 501);
});

test('ACLED: OAuth password grant, bearer token reused, mapped to GeoJSON', async () => {
  reset();
  let tokens = 0;
  routes.push([/acleddata\.com\/oauth\/token/, (u, init) => { tokens++; assert.match(String(init.body), /grant_type=password/); assert.match(String(init.body), /client_id=acled/); return ok({ access_token: 'tok123', expires_in: 86400 }); }]);
  routes.push([/acleddata\.com\/api\/acled\/read/, (u, init) => { assert.equal(init.headers.authorization, 'Bearer tok123'); return ok({ status: 200, data: [{ event_id_cnty: 'SDN1', event_date: '2026-12-20', event_type: 'Battles', sub_event_type: 'Armed clash', actor1: 'RSF', actor2: 'SAF', country: 'Sudan', location: 'El Fasher', latitude: '13.63', longitude: '25.35', fatalities: '12', notes: 'n', source: 's' }] }); }]);
  const g = await (await call('/v1/acled?days=7', SECRETS)).json();
  assert.equal(g.features[0].properties.fat, 12);
  assert.deepEqual(g.features[0].geometry.coordinates, [25.35, 13.63]);
  store.clear();
  await call('/v1/acled?days=14', SECRETS);
  assert.equal(tokens, 1, 'token should be cached between requests');
  assert.deepEqual(acledToGeoJSON({ data: [{ latitude: 'x', longitude: '1' }] }).features, []);
});

test('Cloudflare Radar outages are normalised', async () => {
  const list = radarToList({ result: { annotations: [{ id: 'a', startDate: '2026-12-20T00:00:00Z', locations: ['IR'], locationsDetails: [{ code: 'IR', name: 'Iran' }], outage: { outageCause: 'GOVERNMENT_DIRECTED', outageType: 'NATIONWIDE' }, description: 'Shutdown', linkedUrl: 'https://x' }] } });
  assert.deepEqual(list[0].locations, ['IR']); assert.equal(list[0].cause, 'GOVERNMENT_DIRECTED');
  reset();
  routes.push([/api\.cloudflare\.com/, (u, init) => { assert.equal(init.headers.authorization, `Bearer ${SECRETS.CF_RADAR_TOKEN}`); return ok({ result: { annotations: [] } }); }]);
  assert.deepEqual(await (await call('/v1/cfradar', SECRETS)).json(), { outages: [] });
});

test('OpenSky uses client-credentials token when configured, anonymous otherwise', async () => {
  reset();
  routes.push([/auth\.opensky-network\.org/, (u, init) => { assert.match(String(init.body), /grant_type=client_credentials/); return ok({ access_token: 'osk', expires_in: 1800 }); }]);
  routes.push([/opensky-network\.org\/api/, (u, init) => ok({ time: 1, states: [], auth: init.headers.authorization || null })]);
  const a = await (await call('/v1/opensky?bbox=-10,40,10,55', SECRETS)).json();
  assert.equal(a.auth, 'Bearer osk');
  assert.ok(calls.at(-1).url.includes('lamin=40'));
  store.clear();
  const b = await (await call('/v1/opensky?bbox=-10,40,10,55', {})).json();
  assert.equal(b.auth, null);
  assert.equal((await call('/v1/opensky?bbox=1,2,x,4', {})).status, 400);
});

test('CORS: locked origins are enforced, preflight answered, non-GET refused', async () => {
  reset();
  const env = { ALLOWED_ORIGINS: 'https://map.example' };
  assert.equal((await call('/health', env)).headers.get('access-control-allow-origin'), 'https://map.example');
  assert.equal((await call('/health', env, { origin: 'https://evil.example' })).status, 403);
  const pre = await worker.fetch(new Request('https://proxy.test/health', { method: 'OPTIONS', headers: { origin: 'https://map.example' } }), env, ctx);
  assert.equal(pre.status, 204);
  const post = await worker.fetch(new Request('https://proxy.test/health', { method: 'POST', headers: { origin: 'https://map.example' } }), env, ctx);
  assert.equal(post.status, 405);
});

test('AIS helpers: message parsing, static data merge, bbox snapshot', () => {
  const ships = new Map();
  const now = Date.now();
  assert.equal(applyMessage(ships, { MessageType: 'PositionReport', MetaData: { MMSI: 211000001, ShipName: 'EVER TEST  ' }, Message: { PositionReport: { Latitude: 12.6, Longitude: 43.3, Sog: 14.2, Cog: 160, TrueHeading: 511, NavigationalStatus: 0 } } }, now), true);
  applyMessage(ships, { MessageType: 'ShipStaticData', MetaData: { MMSI: 211000001 }, Message: { ShipStaticData: { Type: 70, Destination: 'SGSIN ', CallSign: 'DABC', ImoNumber: 9000001, Name: 'EVER TEST' } } }, now);
  assert.equal(applyMessage(ships, { MessageType: 'PositionReport', MetaData: { MMSI: 2 }, Message: { PositionReport: { Latitude: 91, Longitude: 0 } } }, now), false);
  const s = ships.get(211000001);
  assert.equal(s.name, 'EVER TEST'); assert.equal(s.type, 70); assert.equal(s.hdg, null); assert.equal(s.dest, 'SGSIN');
  assert.equal(snapshot(ships, [40, 10, 50, 20], now).features.length, 1);
  assert.equal(snapshot(ships, [0, 0, 10, 10], now).features.length, 0);
  assert.equal(snapshot(ships, [40, 10, 50, 20], now + 31 * 60_000).features.length, 0, 'stale ships expire');
  assert.deepEqual(snapBox([41.2, 11.9, 44.1, 13.2]), [40, 10, 45, 15]);
});

test('AisHub Durable Object subscribes to requested areas and returns positions', async () => {
  reset();
  const sent = []; const listeners = {};
  const fakeWs = { accept() {}, send: (m) => sent.push(JSON.parse(m)), close() {}, addEventListener: (t, fn) => { listeners[t] = fn; } };
  routes.push([/stream\.aisstream\.io/, () => ({ status: 101, webSocket: fakeWs })]);
  let alarm = null;
  const hub = new AisHub({ storage: { setAlarm: async (t) => { alarm = t; } } }, { AISSTREAM_KEY: 'ais-key' });
  let r = await (await hub.fetch(new Request('https://ais.internal/snapshot?bbox=41,11,44,14'))).json();
  assert.equal(r.meta.status, 'live');
  assert.equal(sent[0].APIKey, 'ais-key');
  assert.deepEqual(sent.at(-1).BoundingBoxes, [[[10, 40], [15, 45]]]);
  listeners.message({ data: JSON.stringify({ MessageType: 'PositionReport', MetaData: { MMSI: 5, ShipName: 'X' }, Message: { PositionReport: { Latitude: 12.5, Longitude: 43.4, Sog: 9, Cog: 90, TrueHeading: 92 } } }) });
  r = await (await hub.fetch(new Request('https://ais.internal/snapshot?bbox=41,11,44,14'))).json();
  assert.equal(r.features.length, 1); assert.equal(r.features[0].properties.hdg, 92);
  assert.ok(alarm > Date.now());
  hub.lastReq = Date.now() - 11 * 60_000; alarm = null;
  await hub.alarm();
  assert.equal(hub.ws, null, 'idle hub disconnects'); assert.equal(alarm, null, 'and stops scheduling alarms');
});
