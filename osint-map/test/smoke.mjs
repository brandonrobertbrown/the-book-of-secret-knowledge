// Offline smoke test: serves the app, mocks every external API with payloads in the
// providers' real response shapes, and checks the whole pipeline renders.
// Run A: direct mode (no proxy). Run B: ?proxy= mode, with the edge proxy's endpoints mocked.
//   node test/smoke.mjs [path/to/node_modules] [screenshot.png]
// Needs: playwright, and maplibre-gl@5 + satellite.js@5 installed in the given node_modules.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const NM = path.resolve(process.argv[2] || 'node_modules');
const SHOT = process.argv[3] || null;
const now = Date.now(), iso = (t) => new Date(t).toISOString();

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=', 'base64');
const square = (lon, lat, d = 2) => ({ type: 'Polygon', coordinates: [[[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]] });
// Fake but valid-format TLEs (ISS-like elements, checksums not validated by satellite.js).
const TLE = 'ISS (ZARYA)\n1 25544U 98067A   26350.50000000  .00016717  00000-0  10270-3 0  9005\n2 25544  51.6400 208.9163 0006317  69.9862  25.2906 15.50000000400000\nCSS (TIANHE)\n1 48274U 21035A   26350.50000000  .00020000  00000-0  23000-3 0  9990\n2 48274  41.4700 100.0000 0005000  90.0000 270.0000 15.60000000300000\n';

const extraQuakes = [];
const MOCKS = [
  [/earthquake\.usgs\.gov/, () => ({ type: 'FeatureCollection', features: [...extraQuakes,
    { type: 'Feature', geometry: { type: 'Point', coordinates: [142.3, 38.1, 30] }, properties: { mag: 6.8, place: '80 km E of Sendai, Japan', time: now - 3600e3, url: 'https://earthquake.usgs.gov/x', tsunami: 1, alert: 'yellow', felt: 120 } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [-117.5, 35.7, 8] }, properties: { mag: 2.1, place: 'Ridgecrest, CA', time: now - 600e3, url: 'https://earthquake.usgs.gov/y', tsunami: 0 } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [28.9, 41.0, 10] }, properties: { mag: 4.9, place: 'Sea of Marmara, Turkey', time: now - 7200e3, url: 'https://earthquake.usgs.gov/z', tsunami: 0 } }] })],
  [/eonet\.gsfc\.nasa\.gov/, () => ({ events: [
    { id: 'E1', title: 'Wildfire — New South Wales', categories: [{ id: 'wildfires', title: 'Wildfires' }], sources: [{ url: 'https://inciweb.example' }], geometry: [{ date: iso(now - 86400e3), type: 'Point', coordinates: [150.5, -33.4] }] },
    { id: 'E2', title: 'Typhoon Example', categories: [{ id: 'severeStorms', title: 'Severe Storms' }], sources: [{ url: 'https://jtwc.example' }], geometry: [{ date: iso(now - 3 * 3600e3), type: 'Point', coordinates: [130, 15], magnitudeValue: 95, magnitudeUnit: 'kts' }] },
    { id: 'E3', title: 'Iceberg A23a', categories: [{ id: 'seaLakeIce', title: 'Sea and Lake Ice' }], sources: [], geometry: [{ date: iso(now - 5 * 86400e3), type: 'Polygon', coordinates: square(-40, -60)['coordinates'] }] }] })],
  [/gdacs\.org/, () => ({ type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [90.4, 23.7] }, properties: { eventtype: 'FL', name: 'Flood in Bangladesh', alertlevel: 'Red', country: 'Bangladesh', fromdate: iso(now - 2 * 86400e3).slice(0, 19), todate: iso(now).slice(0, 19), iscurrent: 'true', url: { report: 'https://www.gdacs.org/report' }, severitydata: { severitytext: 'Magnitude 2' } } },
    { type: 'Feature', geometry: square(90.4, 23.7), properties: { eventtype: 'FL' } }] })],
  [/api\.weather\.gov/, () => ({ type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: square(-97.5, 35.4, 0.5), properties: { event: 'Tornado Warning', severity: 'Extreme', headline: 'Tornado Warning issued', areaDesc: 'Oklahoma County, OK', sent: iso(now - 900e3), expires: iso(now + 1800e3), senderName: 'NWS Norman OK' } },
    { type: 'Feature', geometry: null, properties: { event: 'Frost Advisory', severity: 'Minor', sent: iso(now) } }] })],
  [/api\.rainviewer\.com/, () => ({ host: 'https://tilecache.rainviewer.com', radar: { past: [{ time: Math.floor(now / 1000) - 600, path: '/v2/radar/123' }] } })],
  [/air-quality-api\.open-meteo\.com/, (u) => { const n = new URL(u).searchParams.get('latitude').split(',').length; return Array.from({ length: n }, (_, i) => ({ current: { us_aqi: (i * 37) % 320, pm2_5: 12.3, pm10: 20, nitrogen_dioxide: 15, ozone: 60 } })); }],
  [/api\.open-meteo\.com/, (u) => { const n = new URL(u).searchParams.get('latitude').split(',').length; return Array.from({ length: n }, (_, i) => ({ current: { time: iso(now).slice(0, 16), temperature_2m: -25 + (i * 7) % 65, relative_humidity_2m: 60, wind_speed_10m: 12, wind_gusts_10m: 25, weather_code: [0, 3, 61, 95][i % 4], pressure_msl: 1012 } })); }],
  [/api\.gdeltproject\.org/, () => ({ articles: [
    { url: 'https://news.example/a', title: 'Drone strike reported near Bakhmut as Ukraine and Russia trade fire', seendate: '20261216T040000Z', domain: 'news.example' },
    { url: 'javascript:alert(1)', title: 'Ukrainian officials say evil link', seendate: '20261216T030000Z', domain: 'evil.example' },
    { url: 'https://news.example/b', title: 'South Sudan clashes displace thousands', seendate: '20261216T020000Z', domain: 'news.example' },
    { url: 'https://news.example/c', title: 'US and UK warships in Red Sea after Houthi missile', seendate: '20261216T010000Z', domain: 'news.example' }] })],
  [/api\.ioda\.inetintel/, () => ({ data: [{ entity: { code: 'IR', name: 'Iran', type: 'country' }, scores: { overall: 5.2e7, bgp: 1e7, 'ping-slash24': 4e7 }, event_cnt: 4 }, { entity: { code: 'SD', name: 'Sudan', type: 'country' }, scores: { overall: 2.1e5 }, event_cnt: 1 }] })],
  [/opensky-network\.org/, () => ({ time: now / 1000, states: [
    ['abc123', 'UAL123  ', 'United States', 0, 0, -100, 40, 10500, false, 240, 85, 0, null, 10600, '1200'],
    ['def456', 'BAW9    ', 'United Kingdom', 0, 0, -30, 50, 11000, false, 250, 260, 0, null, 11000, '7700'],
    ['789abc', '', 'France', 0, 0, 2.35, 48.85, null, true, 0, 0, 0, null, null, null]] })],
  [/api\.wheretheiss\.at/, () => ({ latitude: 20 + Math.random(), longitude: -40 + Math.random() * 5, altitude: 420.1, velocity: 27600, visibility: 'daylight', timestamp: Math.floor(now / 1000), footprint: 4500 })],
  [/celestrak\.org/, () => TLE],
  [/ovation_aurora_latest/, () => ({ 'Forecast Time': iso(now), coordinates: [[10, 67, 40], [200, 65, 12], [100, 68, 1], [350, -70, 25]] })],
  [/noaa-planetary-k-index/, () => [['time_tag', 'Kp', 'a_running', 'station_count'], [iso(now - 3 * 3600e3).slice(0, 19).replace('T', ' '), '5.33', '56', '8']]],
  [/api\.worldbank\.org/, (u) => [{ page: 1 }, ['USA', 'CHN', 'IND', 'BRA', 'RUS', 'UKR', 'IRN', 'FRA', 'NGA', 'AUS'].map((c, i) => ({ countryiso3code: c, date: '2024', value: u.includes('ELC') ? (i < 8 ? 100 : 60 + i) : (i + 1) * (u.includes('POP') ? 3.1e7 : 4100) }))]],
  [/restcountries\.com/, () => ({ name: { official: 'Islamic Republic of Iran' }, capital: ['Tehran'], region: 'Asia', subregion: 'Southern Asia', languages: { fas: 'Persian' }, currencies: { IRR: { name: 'Iranian rial', symbol: '﷼' } }, area: 1648195, borders: ['AFG', 'ARM'], flags: { svg: 'https://flagcdn.com/ir.svg' }, timezones: ['UTC+03:30'] })],
  [/wikipedia\.org/, () => ({ extract: 'Iran is a country in West Asia. <script>alert(1)</script>', content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Iran' } } })],
  [/nominatim/, () => [{ boundingbox: ['35.5', '35.9', '51.1', '51.6'] }]],
];

const NE = path.resolve(process.env.NE_JSON || '');
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!p.startsWith(ROOT) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(p)] || 'application/octet-stream';
  res.writeHead(200, { 'content-type': type }); fs.createReadStream(p).pipe(res);
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}/`;

const results = [], check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const errors = [], unmocked = new Set();
page.on('pageerror', (e) => errors.push(e.message));
const warnings = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); if (m.type() === 'warning') warnings.push(m.text()); });
page.on('dialog', (d) => { errors.push('DIALOG (XSS!): ' + d.message()); d.dismiss(); });

const proxied = [];
const PROXY = 'https://proxy.test';
const mockFor = (u) => { for (const [re, fn] of MOCKS) if (re.test(u)) { const b = fn(u); return { body: typeof b === 'string' ? b : JSON.stringify(b), contentType: typeof b === 'string' ? 'text/plain' : 'application/json' }; } return null; };
async function handle(route) {
  const u = route.request().url();
  if (u.startsWith(base)) return route.continue();
  const cors = { 'access-control-allow-origin': '*' };
  if (u.includes('unpkg.com/maplibre-gl')) return route.fulfill({ path: path.join(NM, 'maplibre-gl/dist', u.split('/').pop()), headers: cors });
  if (u.includes('unpkg.com/satellite.js')) return route.fulfill({ path: path.join(NM, 'satellite.js/dist/satellite.min.js'), headers: cors });
  if (u.includes('natural-earth-vector') && fs.existsSync(NE)) return route.fulfill({ path: NE, headers: { ...cors, 'content-type': 'application/json' } });
  if (/\{z\}|\/\d+\/\d+\/\d+(@2x)?\.(png|jpg)|tile|gibs|flagcdn/.test(u)) return route.fulfill({ body: PNG, contentType: 'image/png', headers: cors });
  if (u.startsWith(PROXY)) return proxyRoute(route, u, cors);
  if (/rainviewer/.test(u) && delayRadar) await new Promise((r) => setTimeout(r, 1500));
  const m = mockFor(u); if (m) return route.fulfill({ ...m, headers: cors });
  unmocked.add(new URL(u).host); return route.abort();
}
let delayRadar = false;
async function proxyRoute(route, u, cors) {
  const url = new URL(u), j = (b) => route.fulfill({ body: JSON.stringify(b), contentType: 'application/json', headers: cors });
  proxied.push(url.pathname);
  if (url.pathname === '/health') return j({ ok: true, version: '0.2.0', feeds: { raw: true, firms: true, acled: true, cfradar: true, opensky_auth: true, ais: true }, raw_hosts: ['earthquake.usgs.gov', 'eonet.gsfc.nasa.gov', 'www.gdacs.org', 'api.gdeltproject.org', 'api.ioda.inetintel.cc.gatech.edu', 'api.wheretheiss.at', 'celestrak.org', 'services.swpc.noaa.gov'] });
  if (url.pathname === '/v1/raw') { const m = mockFor(url.searchParams.get('u')); return m ? route.fulfill({ ...m, headers: { ...cors, 'x-osint-cache': 'hit' } }) : route.fulfill({ status: 403, body: '{"error":"host not allowed"}', headers: cors }); }
  if (url.pathname === '/v1/firms') return j({ type: 'FeatureCollection', features: [[150.5, -33.4, 820], [-120.1, 38.2, 35], [36.8, -1.3, 4]].map(([lon, lat, frp]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { frp, conf: 'h', t: now - 3600e3, sat: 'N20', dn: 'D', bt: 340 } })) });
  if (url.pathname === '/v1/acled') return j({ type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [25.35, 13.63] }, properties: { id: 'SDN1', date: new Date(now - 2 * 86400e3).toISOString().slice(0, 10), type: 'Battles', sub: 'Armed clash', a1: 'RSF', a2: 'SAF', country: 'Sudan', loc: 'El Fasher', fat: 14, notes: 'Clashes <img src=x onerror=alert(1)>', src: 'Local media' } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [2.35, 48.86] }, properties: { id: 'FRA1', date: new Date(now - 86400e3).toISOString().slice(0, 10), type: 'Protests', sub: 'Peaceful protest', a1: 'Protesters', a2: '', country: 'France', loc: 'Paris', fat: 0, notes: '', src: 'AFP' } }] });
  if (url.pathname === '/v1/cfradar') return j({ outages: [{ id: 'o1', start: new Date(now - 5 * 3600e3).toISOString(), end: null, scope: '', description: 'Government-directed shutdown', cause: 'GOVERNMENT_DIRECTED', type: 'NATIONWIDE', locations: ['IR'], names: ['Iran'], asns: ['AS58224 TCI'], url: 'https://radar.cloudflare.com/x' }] });
  if (url.pathname === '/v1/opensky') return route.fulfill({ ...mockFor('https://opensky-network.org/api/states/all'), headers: cors });
  if (url.pathname === '/v1/ais') return j({ type: 'FeatureCollection', features: [[43.3, 12.6, 70, 0, 'EVER TEST'], [43.1, 12.9, 80, 6, 'STUCK TANKER'], [42.9, 13.2, 35, 0, 'WARSHIP']].map(([lon, lat, type, nav, name], i) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { mmsi: 211000000 + i, name, sog: 12, cog: 160, hdg: 158, nav, type, dest: 'SGSIN', call: '', imo: null, t: now - 60e3 } })), meta: { status: 'live', tracked: 3, areas: 1, messages: 9 } });
  return route.fulfill({ status: 404, body: '{"error":"not found"}', headers: cors });
}
await page.route('**/*', handle);

// Enable every layer for the test via saved prefs.
await page.addInitScript(() => localStorage.setItem('osint.prefs', JSON.stringify({ enabled: ['quakes', 'eonet', 'gdacs', 'nws', 'radar', 'thermal', 'cityweather', 'aqi', 'gdelt', 'ioda', 'aircraft', 'iss', 'stations', 'sats', 'aurora', 'night'], choro: 'SP.POP.TOTL' })));
await page.goto(base);
await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
await page.waitForTimeout(6000);

const st = await page.evaluate(() => {
  const { map, LAYERS, health, layerData } = window.__osint;
  const h = Object.fromEntries([...health].map(([k, v]) => [k, v.status + (v.error ? ':' + v.error : '')]));
  const n = Object.fromEntries([...layerData].map(([k, v]) => [k, v.features.length]));
  return { h, n, layers: map.getStyle().layers.length, proj: map.getProjection()?.type, total: LAYERS.length, feed: document.querySelectorAll('#feed li:not(.empty)').length, choro: document.querySelector('#choro-legend').textContent };
});
check('boot without page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
check('globe projection active', st.proj === 'globe', st.proj);
const expectData = { quakes: 3, eonet: 3, gdacs: 1, nws: 1, cityweather: 100, aqi: 100, gdelt: 5, ioda: 2, aircraft: 3, iss: 1, stations: 2, sats: 2, aurora: 3, night: 1 };
for (const [id, n] of Object.entries(expectData)) check(`layer ${id} rendered ${n}+ features`, (st.n[id] || 0) >= n && st.h[id]?.startsWith('ok'), `got ${st.n[id]} · ${st.h[id]}`);
for (const id of ['radar', 'thermal']) check(`raster ${id} attached`, st.h[id] === 'ok', st.h[id]);
check('feed populated (elevated+)', st.feed >= 6, `${st.feed} items`);
check('choropleth legend rendered', /no data/.test(st.choro), st.choro.slice(0, 60));
check('Kp HUD shows storm level', /Kp 5\.3 G1/.test(await page.textContent('#hud-kp')), await page.textContent('#hud-kp'));

// Popup on a quake: project its coords to pixels and click.
const pxl = await page.evaluate(() => { const m = window.__osint.map; m.jumpTo({ center: [142.3, 38.1], zoom: 5 }); return null; });
await page.waitForTimeout(1200);
const p = await page.evaluate(() => { const m = window.__osint.map, r = m.project([142.3, 38.1]), b = m.getCanvas().getBoundingClientRect(); return [r.x + b.left, r.y + b.top]; });
await page.mouse.click(p[0], p[1]);
await page.waitForTimeout(500);
const pop = await page.textContent('.maplibregl-popup-content').catch(() => '');
check('click opens feature popup', /M6\.8/.test(pop) && /TSUNAMI|Tsunami/i.test(pop), pop.slice(0, 70));

// GDELT popup must drop javascript: URLs.
await page.evaluate(() => window.__osint.map.jumpTo({ center: [31.4, 7.0], zoom: 5 }));
await page.waitForTimeout(1200);
const g = await page.evaluate(() => { const m = window.__osint.map, r = m.project([30.390151, 7.230477]), b = m.getCanvas().getBoundingClientRect(); return [r.x + b.left, r.y + b.top]; });
await page.mouse.click(g[0], g[1]); await page.waitForTimeout(500);
const gh = await page.innerHTML('.maplibregl-popup-content').catch(() => '');
check('GDELT popup sanitises links', gh.includes('news.example/b') && !gh.includes('javascript:'), gh.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 90));

const gd = await page.evaluate(() => { const d = window.__osint.layerData.get('gdelt'); const L = window.__osint.LAYERS.find((l) => l.id === 'gdelt');
  const ukr = d.features.find((f) => f.properties.name === 'Ukraine'); return { names: d.features.map((f) => f.properties.name).sort(), ukrCount: ukr?.properties.count, ukrPop: ukr ? L.popup(ukr.properties) : '' }; });
check('GDELT headline geolocation (longest-match, aliases)', JSON.stringify(gd.names) === JSON.stringify(['Russia', 'S. Sudan', 'United Kingdom', 'United States of America', 'Ukraine', 'Yemen'].sort()) && gd.ukrCount === 2, gd.names.join(', '));
check('GDELT drops javascript: links', gd.ukrPop.includes('news.example/a') && !gd.ukrPop.includes('javascript:'));

// Dossier on Iran.
await page.evaluate(() => window.__osint.map.jumpTo({ center: [54, 32], zoom: 4 }));
await page.waitForTimeout(1200);
await page.keyboard.press('Escape');
const ir = await page.evaluate(() => { const m = window.__osint.map, r = m.project([54, 32]), b = m.getCanvas().getBoundingClientRect(); return [r.x + b.left, r.y + b.top]; });
await page.evaluate(() => document.querySelector('.maplibregl-popup')?.remove());
await page.mouse.click(ir[0], ir[1]); await page.waitForTimeout(1500);
const dos = await page.textContent('#dossier');
check('country dossier compiles', /Islamic Republic of Iran/.test(dos) && /Indicators/.test(dos) && /Internet outages/.test(dos), dos.slice(0, 80).replace(/\s+/g, ' '));
check('dossier escapes HTML from sources', !(await page.innerHTML('#dossier')).includes('<script>'));

await page.click('button[data-tab="sources"]'); await page.waitForTimeout(300);
check('sources tab lists all feeds + roadmap', (await page.$$('#sources tr')).length >= st.total + 6, `${(await page.$$('#sources tr')).length} rows`);

await page.click('#proj'); await page.waitForTimeout(300);
check('projection toggles to mercator', (await page.evaluate(() => window.__osint.map.getProjection()?.type)) === 'mercator');
await page.click('#proj');

const dl = page.waitForEvent('download'); await page.click('#export');
const d = await dl; const gj = JSON.parse(fs.readFileSync(await d.path(), 'utf8'));
check('GeoJSON export contains features', gj.features.length > 200, `${gj.features.length} features`);
check('no errors after interaction', errors.length === 0, errors.slice(0, 3).join(' | '));
if (unmocked.size) console.log('unmocked hosts (aborted):', [...unmocked].join(', '));

// ---- v0.2 regression checks for the PR #1 review findings (run A, direct mode) ----
check('aircraft color expression evaluates (boolean case conditions)', !warnings.some((w) => /Expected value to be of type boolean/.test(w)), warnings.filter((w) => /boolean/.test(w)).slice(0, 1).join(''));
await page.selectOption('#choro', 'EG.ELC.ACCS.ZS'); await page.waitForTimeout(1500);
const fillExpr = await page.evaluate(() => window.__osint.map.getPaintProperty('countries-fill', 'fill-color'));
const stepStops = JSON.stringify(fillExpr).includes('"step"') ? fillExpr[3].slice(3).filter((_, i) => i % 2 === 0) : [];
check('choropleth with repeated quantiles: step stops strictly ascending', stepStops.includes(100) && stepStops.every((v, i) => i === 0 || v > stepStops[i - 1]), JSON.stringify(stepStops));
check('choropleth legend for electricity access', /≥ 100%/.test(await page.textContent('#choro-legend')), (await page.textContent('#choro-legend')).slice(0, 60));
await page.evaluate(() => document.querySelector('[data-toggle="truecolor"]').click()); await page.waitForTimeout(1200);
await page.selectOption('#basemap', 'satellite'); await page.waitForTimeout(500);
const order = await page.evaluate(() => window.__osint.map.getStyle().layers.map((l) => l.id));
check('basemap switch keeps true-color imagery above the base', order.includes('truecolor') && order.indexOf('base') < order.indexOf('truecolor'), `base@${order.indexOf('base')} truecolor@${order.indexOf('truecolor')}`);
const keyedA = await page.evaluate(() => Object.fromEntries(['firms', 'acled', 'ais', 'cfradar'].map((id) => [id, window.__osint.health.get(id)?.error || 'none'])));
await page.evaluate(() => ['firms', 'acled', 'ais', 'cfradar'].forEach((id) => document.querySelector(`[data-toggle="${id}"]`).click())); await page.waitForTimeout(800);
const keyedA2 = await page.evaluate(() => Object.fromEntries(['firms', 'acled', 'ais', 'cfradar'].map((id) => [id, window.__osint.health.get(id)?.error || 'none'])));
check('keyed layers without a proxy report "requires the OSINT proxy"', Object.values(keyedA2).every((e) => /requires the OSINT proxy/.test(e)) && keyedA.firms === 'none', JSON.stringify(keyedA2).slice(0, 120));
check('no errors after v0.2 checks (run A)', errors.length === 0, errors.slice(0, 3).join(' | '));
await page.close();

// ================= Run B: proxy mode =================
const pageB = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const errorsB = [];
pageB.on('pageerror', (e) => errorsB.push(e.message));
pageB.on('console', (m) => { if (m.type() === 'error') errorsB.push(m.text()); });
pageB.on('dialog', (d) => { errorsB.push('DIALOG (XSS!): ' + d.message()); d.dismiss(); });
await pageB.route('**/*', handle);
delayRadar = true;
await pageB.addInitScript(() => { if (!sessionStorage.getItem('init')) { sessionStorage.setItem('init', 1); localStorage.clear(); localStorage.setItem('osint.prefs', JSON.stringify({ enabled: ['quakes', 'eonet', 'gdelt', 'ioda', 'aircraft', 'iss', 'stations', 'firms', 'acled', 'cfradar', 'ais'] })); } });
await pageB.goto(`${base}?proxy=${encodeURIComponent(PROXY)}`);
await pageB.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
await pageB.waitForTimeout(5000);
const sb = await pageB.evaluate(() => {
  const { health, layerData, proxy } = window.__osint;
  return { proxy: proxy.url, feeds: proxy.info?.feeds, h: Object.fromEntries([...health].map(([k, v]) => [k, `${v.status}|${v.via || ''}|${v.error || ''}`])), n: Object.fromEntries([...layerData].map(([k, v]) => [k, v.features.length])), stored: localStorage.getItem('osint.proxy') };
});
check('proxy URL taken from ?proxy= and persisted', sb.proxy === PROXY && sb.stored === PROXY, `${sb.proxy} / ${sb.stored}`);
check('proxy /health probed; keyed feeds advertised', sb.feeds?.firms && sb.feeds?.ais, JSON.stringify(sb.feeds));
for (const id of ['quakes', 'eonet', 'gdelt', 'ioda', 'iss', 'stations']) check(`run B: ${id} fetched via proxy /v1/raw`, sb.h[id]?.startsWith('ok|proxy'), sb.h[id]);
check('run B: aircraft via proxy /v1/opensky', sb.h.aircraft?.startsWith('ok|proxy') && sb.n.aircraft === 3 && proxied.includes('/v1/opensky'), `${sb.h.aircraft} n=${sb.n.aircraft}`);
check('FIRMS points layer (3 detections)', sb.n.firms === 3 && sb.h.firms.startsWith('ok'), `${sb.n.firms} · ${sb.h.firms}`);
check('ACLED events layer (2 events)', sb.n.acled === 2 && sb.h.acled.startsWith('ok'), `${sb.n.acled} · ${sb.h.acled}`);
check('Cloudflare Radar outage placed on Iran', sb.n.cfradar === 1 && sb.h.cfradar.startsWith('ok'), `${sb.n.cfradar} · ${sb.h.cfradar}`);
check('AIS skipped at global zoom (asks to zoom in)', (sb.n.ais ?? 0) === 0 && !proxied.includes('/v1/ais'), `n=${sb.n.ais}`);
await pageB.evaluate(() => { window.__osint.map.jumpTo({ center: [43.2, 12.9], zoom: 7 }); });
await pageB.waitForTimeout(800);
await pageB.evaluate(() => window.__osint.refresh('ais')); await pageB.waitForTimeout(1200);
const aisN = await pageB.evaluate(() => window.__osint.layerData.get('ais')?.features.length);
check('AIS vessels load when zoomed to the Red Sea', aisN === 3 && proxied.includes('/v1/ais'), `n=${aisN}`);
const shipPx = await pageB.evaluate(() => { const m = window.__osint.map, r = m.project([43.1, 12.9]), b = m.getCanvas().getBoundingClientRect(); return [r.x + b.left, r.y + b.top]; });
await pageB.mouse.click(shipPx[0], shipPx[1]); await pageB.waitForTimeout(500);
const shipPop = await pageB.textContent('.maplibregl-popup-content').catch(() => '');
check('ship popup shows name, type and status', /STUCK TANKER/.test(shipPop) && /Tanker/.test(shipPop) && /aground/.test(shipPop), shipPop.slice(0, 80));
await pageB.selectOption('#feed-window', '604800000'); // ACLED event is 2 days old
// The feed re-render is debounced; wait for it rather than sleeping a fixed time (software GL can delay timers).
await pageB.waitForFunction(() => /El Fasher/.test(document.querySelector('#feed').textContent), null, { timeout: 5000 }).catch(() => {});
const feedB = await pageB.textContent('#feed');
check('keyed layers feed the live feed', /Armed clash: El Fasher/.test(feedB) && /internet outage: Iran/i.test(feedB) && /Intense fire detection/.test(feedB), ['El Fasher', 'outage: Iran', 'Intense fire'].map((k) => `${k}:${feedB.includes(k)}`).join(' ') + (feedB.includes('El Fasher') ? '' : ' DEBUG ' + JSON.stringify(await pageB.evaluate(() => ({ win: document.querySelector('#feed-window').value, sev: document.querySelector('#feed-sev').value, n: document.querySelectorAll('#feed li').length, acled: window.__osint.layerData.get('acled')?.features.map((f) => [f.properties.t, f.properties.fat]), h: window.__osint.health.get('acled') })))) + ' FEED ' + feedB.slice(0, 400));
await pageB.evaluate(() => window.__osint.map.jumpTo({ center: [25.35, 13.63], zoom: 6 })); await pageB.waitForTimeout(800);
const ac = await pageB.evaluate(() => { const m = window.__osint.map, r = m.project([25.35, 13.63]), b = m.getCanvas().getBoundingClientRect(); return [r.x + b.left, r.y + b.top]; });
await pageB.evaluate(() => document.querySelector('.maplibregl-popup')?.remove());
await pageB.mouse.click(ac[0], ac[1]); await pageB.waitForTimeout(500);
const acPop = await pageB.innerHTML('.maplibregl-popup-content').catch(() => '');
check('ACLED popup escapes event notes', /RSF/.test(acPop) && !acPop.includes('<img'), acPop.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 80));

// Raster race (review finding): enable radar, disable before its metadata arrives.
// (re-query the checkbox: the row re-renders after each toggle)
await pageB.evaluate(() => { document.querySelector('[data-toggle="radar"]').click(); setTimeout(() => document.querySelector('[data-toggle="radar"]').click(), 200); });
await pageB.waitForTimeout(2500);
const radarState = await pageB.evaluate(() => { const m = window.__osint.map; return m.getLayer('radar') ? m.getLayoutProperty('radar', 'visibility') || 'visible' : 'absent'; });
check('radar toggled off during load stays hidden', radarState === 'absent' || radarState === 'none', radarState);
delayRadar = false;

// Alerts: baseline is silent, a genuinely new M7.1 quake fires.
const before = await pageB.evaluate(() => window.__osint.alerts.log.length);
extraQuakes.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [-72.6, -38.7, 20] }, properties: { mag: 7.1, place: 'near Temuco, Chile', time: Date.now(), url: 'https://earthquake.usgs.gov/n', tsunami: 1 } });
await pageB.evaluate(() => window.__osint.refresh('quakes')); await pageB.waitForTimeout(1200);
const al = await pageB.evaluate(() => ({ log: window.__osint.alerts.log.map((a) => `${a.rule}: ${a.item.title}`), hud: document.querySelector('#hud-alerts').textContent, toast: document.querySelector('#toasts')?.textContent || '' }));
check('alerts silent for events present at load', before === 0, `${before} at baseline`);
check('new M7.1 quake fires an alert + toast + HUD count', al.log.length === 1 && /M7\.1/.test(al.log[0]) && al.hud === '1' && /M7\.1/.test(al.toast), al.log.join(' | '));
await pageB.click('button[data-tab="alerts"]'); await pageB.waitForTimeout(200);
await pageB.fill('#rule-form input[name=name]', 'Red Sea watch'); await pageB.fill('#rule-form input[name=kw]', 'tanker');
await pageB.click('#rule-form button'); await pageB.waitForTimeout(200);
const rules = await pageB.evaluate(() => JSON.parse(localStorage.getItem('osint.alerts')).map((r) => r.name));
check('alert rule added from the Alerts tab and persisted', rules.includes('Red Sea watch') && rules.length === 4, rules.join(', '));
await pageB.click('button[data-tab="sources"]'); await pageB.waitForTimeout(300);
const pbox = await pageB.textContent('#proxy-box');
check('Sources tab shows proxy connected with feed list', /Connected · proxy v0\.2\.0/.test(pbox) && /✓ firms/.test(pbox), pbox.replace(/\s+/g, ' ').slice(0, 90));
check('no page errors in proxy mode', errorsB.length === 0, errorsB.slice(0, 3).join(' | '));

if (SHOT) {
  await pageB.click('button[data-tab="feed"]');
  await pageB.evaluate(() => { document.querySelector('.maplibregl-popup')?.remove(); window.__osint.map.jumpTo({ center: [40, 22], zoom: 1.9 }); });
  await pageB.waitForTimeout(2000);
  await pageB.screenshot({ path: SHOT });
}
await browser.close(); server.close();

const files = ['index.html', 'css/app.css', ...fs.readdirSync(path.join(ROOT, 'js'), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => 'js/' + f), ...fs.readdirSync(path.join(ROOT, 'proxy/src')).map((f) => 'proxy/src/' + f), 'proxy/wrangler.toml'].sort();
const receipt = {
  artifact: 'osint-map', version: '0.2.0', generated: new Date().toISOString(), mode: 'offline smoke test: run A direct, run B via mocked edge proxy (all external APIs mocked in their documented response shapes)',
  passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, checks: results,
  files: Object.fromEntries(files.map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, f))).digest('hex')])),
};
fs.writeFileSync(path.join(ROOT, 'test/SMOKE_RECEIPT_LATEST.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log(`\n${receipt.passed} passed, ${receipt.failed} failed`);
process.exit(receipt.failed ? 1 : 0);
