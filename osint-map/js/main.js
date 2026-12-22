import { health, onHealth, setHealth, fetchData, esc, timeAgo, isoUTC, safeUrl, proxy, probeProxy, setProxyUrl } from './core.js';
import { earthquakes, eonet, gdacs } from './layers/hazards.js';
import { radar, thermal, truecolor, nwsAlerts, cityWeather, airQuality } from './layers/weather.js';
import { iss, satsVisual, satsStations, satsStarlink, aurora, terminator, fetchKp } from './layers/space.js';
import { aircraft } from './layers/aviation.js';
import { gdelt, ioda } from './layers/intel.js';
import { firms, acled, ais, cfradar, shipIcon } from './layers/keyed.js';
import { AlertEngine } from './alerts.js';
import { loadCountries, applyChoropleth, dossier, INDICATORS } from './countries.js';

export const VERSION = '0.2.0';

// ---- Layer registry: add a module here and it appears everywhere (panel, feed, sources, export). ----
const LAYERS = [
  earthquakes, eonet, gdacs, firms,
  nwsAlerts, radar, thermal, truecolor, cityWeather,
  airQuality,
  gdelt, acled,
  ioda, cfradar,
  aircraft,
  ais,
  iss, satsStations, satsVisual, satsStarlink, aurora, terminator,
];
const CATEGORY_ORDER = ['Natural Hazards', 'Geopolitics & Security', 'Infrastructure & Cyber', 'Aviation', 'Maritime', 'Weather & Atmosphere', 'Environment', 'Space & Orbit'];
const byId = Object.fromEntries(LAYERS.map((l) => [l.id, l]));

// Planned sources needing keys/relays — listed in the Sources tab so the roadmap is visible.
const ROADMAP = [
  ['Georeferenced conflict deaths (research grade)', 'UCDP GED', 'needs free API token; monthly candidate data'],
  ['BGP hijacks / route leaks', 'Cloudflare Radar BGP, RIPE RIS Live', 'proxy route to add'],
  ['Cyber threat IOCs by geo', 'abuse.ch / GreyNoise / Shodan', 'needs keys; IP→geo enrichment'],
  ['Shipping chokepoint transits', 'IMF PortWatch', 'ArcGIS feature service, CORS to verify'],
  ['Satellite imagery change detection', 'Sentinel Hub / Copernicus', 'needs OAuth client'],
];

const BASEMAPS = {
  dark: { label: 'Dark ops', tiles: ['a', 'b', 'c', 'd'].map((s) => `https://${s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}@2x.png`), attr: '© OpenStreetMap © CARTO', size: 512 },
  satellite: { label: 'Satellite (Esri)', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], attr: 'Imagery © Esri, Maxar, Earthstar Geographics', size: 256 },
  light: { label: 'Light', tiles: ['a', 'b', 'c', 'd'].map((s) => `https://${s}.basemaps.cartocdn.com/light_nolabels/{z}/{x}/{y}@2x.png`), attr: '© OpenStreetMap © CARTO', size: 512 },
  topo: { label: 'Terrain (OpenTopoMap)', tiles: ['a', 'b', 'c'].map((s) => `https://${s}.tile.opentopomap.org/{z}/{x}/{y}.png`), attr: '© OpenStreetMap, SRTM | © OpenTopoMap', size: 256, maxzoom: 17 },
};

const REGIONS = {
  'Global': [-180, -60, 180, 80], 'North America': [-168, 14, -52, 72], 'Latin America & Caribbean': [-118, -56, -33, 33],
  'Europe': [-25, 34, 45, 71], 'Middle East & North Africa': [-17, 12, 63, 43], 'Sub-Saharan Africa': [-18, -35, 52, 18],
  'Russia & Central Asia': [26, 35, 180, 78], 'South Asia': [60, 5, 98, 37], 'East Asia': [97, 18, 146, 54], 'Southeast Asia': [92, -11, 141, 28],
  'Oceania': [110, -48, 180, 0], 'Arctic': [-180, 60, 180, 85], '— Hotspots —': null,
  'Ukraine / Black Sea': [22, 43, 41, 53], 'Israel / Gaza / Lebanon': [33.5, 29.4, 36.7, 34.8], 'Red Sea / Bab-el-Mandeb': [32, 10, 46, 24],
  'Taiwan Strait': [115, 20, 125, 27.5], 'Korean Peninsula': [124, 33, 131, 43.5], 'South China Sea': [104, 2, 122, 23],
  'Strait of Hormuz': [52, 23, 60, 28.5], 'Sahel': [-17, 10, 25, 22], 'Kashmir': [72, 32, 80.5, 37.5], 'Sudan': [21, 8, 39, 23],
};

// ---- State ----
const prefs = JSON.parse(localStorage.getItem('osint.prefs') || '{}');
const enabled = new Set(prefs.enabled || LAYERS.filter((l) => l.defaultOn).map((l) => l.id));
const layerData = new Map(); // id -> FeatureCollection
const feedStore = new Map(); // id -> [items]
const counts = new Map();
const timers = new Map();
const alerts = new AlertEngine({ onAlert: (a) => notify(a) });
let countries, choroInd = prefs.choro || 'none', basemap = prefs.basemap || 'dark';
const savePrefs = () => localStorage.setItem('osint.prefs', JSON.stringify({ enabled: [...enabled], choro: choroInd, basemap, labels: prefs.labels !== false, proj: prefs.proj || 'globe' }));

// ---- Map ----
const GROUPS = ['base', 'under', 'countries', 'raster', 'shade', 'fill', 'lines', 'points'];
const style = {
  version: 8,
  projection: { type: prefs.proj === 'mercator' ? 'mercator' : 'globe' },
  sky: { 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0] },
  sources: {
    base: { type: 'raster', tiles: BASEMAPS[basemap].tiles, tileSize: BASEMAPS[basemap].size, attribution: BASEMAPS[basemap].attr, maxzoom: BASEMAPS[basemap].maxzoom || 19 },
    labels: { type: 'raster', tiles: ['a', 'b', 'c', 'd'].map((s) => `https://${s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}@2x.png`), tileSize: 512 },
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#05080d' } },
    { id: 'base', type: 'raster', source: 'base' },
    ...GROUPS.map((g) => ({ id: `end-${g}`, type: 'background', layout: { visibility: 'none' }, paint: {} })),
    { id: 'labels', type: 'raster', source: 'labels', layout: { visibility: prefs.labels === false ? 'none' : 'visible' }, paint: { 'raster-opacity': 0.85 } },
  ],
};

const map = new maplibregl.Map({ container: 'map', style, center: [20, 25], zoom: 1.6, hash: true, attributionControl: { compact: true }, maxPitch: 75 });
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
window.__osint = { map, LAYERS, health, layerData, VERSION, alerts, proxy, refresh: (id) => refresh(byId[id]) };

const ctx = {
  map,
  bounds() { const b = map.getBounds(); return [Math.max(-180, b.getWest()), Math.max(-85, b.getSouth()), Math.min(180, b.getEast()), Math.min(85, b.getNorth())]; },
  center() { const c = map.getCenter(); return [c.lng, c.lat]; },
  countries: null,
};

function planeIcon() {
  const s = 48, c = document.createElement('canvas'); c.width = c.height = s;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.beginPath();
  const P = [[24, 2], [28, 18], [46, 28], [46, 32], [28, 27], [27, 39], [33, 44], [33, 47], [24, 44], [15, 47], [15, 44], [21, 39], [20, 27], [2, 32], [2, 28], [20, 18]];
  P.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill();
  return g.getImageData(0, 0, s, s);
}

// ---- Layer lifecycle ----
function ensureLayer(def) {
  if (map.getSource(def.id)) return;
  if (def.type === 'raster') return; // added once tiles are known
  map.addSource(def.id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  for (const spec of def.layers(def.id)) {
    const { group = 'points', interactive, ...s } = spec;
    map.addLayer(s, `end-${group}`);
    if (interactive) interactiveLayers.set(s.id, def);
  }
}
const interactiveLayers = new Map();

function setVisible(def, on) {
  const ids = def.type === 'raster' ? [def.id] : def.layers(def.id).map((s) => s.id);
  for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
}

async function refresh(def) {
  if (!enabled.has(def.id) || (document.hidden && def.refreshMs < 60_000)) return;
  try {
    if (def.type === 'raster') {
      const t = await def.tiles(ctx);
      if (!enabled.has(def.id)) return; // toggled off while metadata was loading
      const src = map.getSource(def.id);
      if (src) src.setTiles(t.tiles);
      else {
        map.addSource(def.id, { type: 'raster', tiles: t.tiles, tileSize: t.tileSize, maxzoom: t.maxzoom, attribution: t.attribution });
        map.addLayer({ id: def.id, type: 'raster', source: def.id, layout: { visibility: enabled.has(def.id) ? 'visible' : 'none' }, paint: { 'raster-opacity': def.opacity ?? 0.8 } }, def.under ? 'end-under' : 'end-raster');
      }
      setHealth(def.id, { status: 'ok', lastOk: Date.now(), count: 1, url: t.tiles[0] });
      counts.set(def.id, 'tiles');
    } else {
      ensureLayer(def);
      const { data, feed = [] } = await def.fetch(ctx);
      map.getSource(def.id)?.setData(data);
      layerData.set(def.id, data);
      feedStore.set(def.id, feed.map((f) => ({ ...f, layer: def.id })));
      alerts.ingest(def.id, feedStore.get(def.id));
      const n = data.features.filter((f) => f.geometry?.type !== 'MultiLineString').length;
      counts.set(def.id, n);
      setHealth(def.id, { count: n });
    }
  } catch (err) {
    console.warn(`[${def.id}]`, err);
    if (health.get(def.id)?.status !== 'error') setHealth(def.id, { status: 'error', error: err.message });
  }
  renderLayerRow(def);
  scheduleFeed();
}

function enable(def, on) {
  if (on) {
    enabled.add(def.id);
    if (def.type !== 'raster') ensureLayer(def);
    setVisible(def, true);
    refresh(def);
    clearInterval(timers.get(def.id));
    timers.set(def.id, setInterval(() => refresh(def), def.refreshMs));
  } else {
    enabled.delete(def.id);
    setVisible(def, false);
    clearInterval(timers.get(def.id)); timers.delete(def.id);
  }
  savePrefs(); renderLayerRow(def); scheduleFeed(); updateHud();
}

let moveTimer;
map.on('moveend', () => {
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => LAYERS.filter((l) => l.refetchOnMove && enabled.has(l.id)).forEach(refresh), 1500);
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) LAYERS.filter((l) => enabled.has(l.id) && l.refreshMs < 60_000).forEach(refresh); });

// ---- Left panel ----
const $ = (s) => document.querySelector(s);
function buildPanel() {
  const root = $('#layers');
  const cats = [...new Set([...CATEGORY_ORDER, ...LAYERS.map((l) => l.category)])];
  root.innerHTML = cats.map((cat) => {
    const ls = LAYERS.filter((l) => l.category === cat);
    return `<section class="cat"><h3>${esc(cat)}</h3>${ls.map((l) => `<div class="layer" id="row-${l.id}"></div>`).join('')}</section>`;
  }).join('') + `<section class="cat"><h3>Economy & Society</h3>
      <label class="sel">Country choropleth <select id="choro">${Object.entries(INDICATORS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}</select></label>
      <div id="choro-legend"></div><div class="hint">Source: World Bank WDI (latest available year). Click any country for a dossier.</div></section>`;
  LAYERS.forEach(renderLayerRow);
  const sel = $('#choro'); sel.value = choroInd;
  sel.onchange = async () => { choroInd = sel.value; savePrefs(); await setChoro(); };
}

function renderLayerRow(def) {
  const row = document.getElementById(`row-${def.id}`); if (!row) return;
  const h = health.get(def.id) || {};
  const on = enabled.has(def.id);
  const open = row.classList.contains('open');
  const status = !on ? 'off' : h.status || 'idle';
  const extra = def.status?.() || '';
  row.className = `layer ${on ? 'on' : ''} ${open ? 'open' : ''}`;
  row.innerHTML = `
    <div class="layer-main">
      <label><input type="checkbox" ${on ? 'checked' : ''} data-toggle="${def.id}"><span class="sw" style="--c:${def.color}"></span><span class="name">${esc(def.name)}</span>${def.needs ? `<span class="key ${proxy.info?.feeds?.[def.needs] ? 'ready' : ''}" title="${proxy.info?.feeds?.[def.needs] ? 'served by your proxy' : 'needs the OSINT proxy with this provider key (Sources tab)'}">KEY</span>` : ''}</label>
      <span class="badge" title="${esc(h.error || '')}">${on ? esc(counts.get(def.id) ?? '…') : ''}</span>
      <span class="dot ${status}" title="${esc(status + (h.error ? ': ' + h.error : ''))}"></span>
      <button class="more" data-more="${def.id}" aria-label="details">▸</button>
    </div>
    <div class="layer-detail">
      <p>${esc(def.description)}</p>
      ${def.legend ? `<div class="legend">${def.legend}</div>` : ''}
      ${def.configurable ? `<form class="cfg" data-cfg="${def.id}"><input name="v" value="${esc(def[def.configurable.key])}" placeholder="${esc(def.configurable.placeholder)}" aria-label="${esc(def.configurable.label)}"><button>Apply</button></form>` : ''}
      ${def.type === 'raster' ? `<label class="opacity">Opacity <input type="range" min="0" max="1" step="0.05" value="${def.opacity ?? 0.8}" data-opacity="${def.id}"></label>` : ''}
      <div class="meta">Source: ${safeUrl(def.source.home) ? `<a href="${esc(def.source.home)}" target="_blank" rel="noopener noreferrer">${esc(def.source.name)}</a>` : esc(def.source.name)}<br>
      Refresh: every ${def.refreshMs >= 60000 ? Math.round(def.refreshMs / 60000) + ' min' : Math.round(def.refreshMs / 1000) + ' s'} · Last OK: ${timeAgo(h.lastOk)}${h.latency != null ? ` · ${h.latency} ms` : ''}${h.via ? ` · ${esc(h.via)}` : ''}${extra ? ' · ' + esc(extra) : ''}
      ${h.error && on ? `<br><span class="warn">Error: ${esc(h.error)}</span>` : ''}${h.note ? `<br><span class="muted">${esc(h.note)}</span>` : ''}</div>
    </div>`;
}

document.addEventListener('change', (e) => {
  const id = e.target.dataset?.toggle; if (id) enable(byId[id], e.target.checked);
});
document.addEventListener('input', (e) => {
  const id = e.target.dataset?.opacity; if (id) { byId[id].opacity = +e.target.value; if (map.getLayer(id)) map.setPaintProperty(id, 'raster-opacity', +e.target.value); }
});
document.addEventListener('click', (e) => {
  const id = e.target.dataset?.more; if (id) document.getElementById(`row-${id}`).classList.toggle('open');
});
document.addEventListener('submit', (e) => {
  const id = e.target.dataset?.cfg; if (!id) return;
  e.preventDefault(); const def = byId[id]; def[def.configurable.key] = e.target.v.value.trim() || def[def.configurable.key]; refresh(def);
});

async function setChoro() {
  try { $('#choro-legend').innerHTML = '<span class="muted">loading…</span>'; $('#choro-legend').innerHTML = await applyChoropleth(map, countries, choroInd); }
  catch (err) { $('#choro-legend').innerHTML = `<span class="warn">World Bank fetch failed: ${esc(err.message)}</span>`; }
}

// ---- Feed ----
const SEV_COL = ['#8b949e', '#58a6ff', '#ff9800', '#ff1744'];
let feedTimer;
function scheduleFeed() { clearTimeout(feedTimer); feedTimer = setTimeout(renderFeed, 250); }
function allFeed() { return [...feedStore.entries()].filter(([id]) => enabled.has(id)).flatMap(([, v]) => v); }
function renderFeed() {
  const win = +$('#feed-window').value, q = $('#feed-q').value.toLowerCase(), minSev = +$('#feed-sev').value;
  const items = allFeed().filter((f) => Date.now() - f.t <= win && f.sev >= minSev && (!q || (f.title + ' ' + f.sub).toLowerCase().includes(q))).sort((a, b) => b.t - a.t).slice(0, 300);
  $('#feed-count').textContent = items.length;
  $('#feed').innerHTML = items.length ? items.map((f, i) => `<li data-i="${i}" style="--c:${SEV_COL[f.sev] || SEV_COL[0]}">
      <div class="ft"><span class="tag" style="--c:${byId[f.layer].color}">${esc(byId[f.layer].name.split(' (')[0])}</span><time>${timeAgo(f.t)}</time></div>
      <div class="ftitle">${esc(f.title)}</div>${f.sub ? `<div class="fsub">${esc(f.sub)}</div>` : ''}</li>`).join('') : '<li class="empty">No events match. Enable more layers or widen the window.</li>';
  $('#feed').onclick = (e) => { const li = e.target.closest('li[data-i]'); if (!li) return; const f = items[+li.dataset.i]; map.flyTo({ center: [f.lon, f.lat], zoom: Math.max(map.getZoom(), 5), speed: 1.6 }); };
  updateHud();
}
['#feed-window', '#feed-q', '#feed-sev'].forEach((s) => $(s).addEventListener('input', scheduleFeed));

// ---- Sources tab ----
function renderSources() {
  const extras = [['countries', 'Country boundaries (Natural Earth)'], ['worldbank', 'World Bank indicators'], ['kp', 'NOAA SWPC Kp index'], ['restcountries', 'REST Countries'], ['wikipedia', 'Wikipedia summaries'], ['nominatim', 'OSM Nominatim geocoder']];
  const rows = [...LAYERS.map((l) => [l.id, l.source.name, l.name]), ...extras.map(([id, n]) => [id, n, '(support)'])];
  $('#sources').innerHTML = `<table class="src"><thead><tr><th></th><th>Source</th><th>Feeds</th><th>Last OK</th><th>ms</th><th>n</th></tr></thead><tbody>
    ${rows.map(([id, name, feeds]) => { const h = health.get(id) || {}; const st = h.status || (enabled.has(id) ? 'idle' : 'off');
      return `<tr title="${esc(h.error || h.url || '')}"><td><span class="dot ${st}"></span></td><td>${esc(name)}${h.via === 'proxy' ? ' <span class="via">proxy</span>' : ''}${h.error ? `<div class="warn">${esc(h.error)}</div>` : ''}</td><td class="muted">${esc(feeds)}</td><td>${timeAgo(h.lastOk)}</td><td>${h.latency ?? ''}</td><td>${esc(h.count ?? '')}</td></tr>`; }).join('')}
    </tbody></table><h5>Roadmap sources (need keys or a relay)</h5><table class="src">${ROADMAP.map(([a, b, c]) => `<tr><td>◌</td><td>${esc(a)}<div class="muted">${esc(b)}</div></td><td class="muted" colspan="4">${esc(c)}</td></tr>`).join('')}</table>`;
}
setInterval(() => { if ($('#tab-sources').classList.contains('active')) { renderSources(); renderProxyBox(); } LAYERS.filter((l) => enabled.has(l.id)).forEach(renderLayerRow); }, 5000);
onHealth(() => { if ($('#tab-sources').classList.contains('active')) renderSources(); });

// ---- Tabs ----
function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${name}`));
  if (name === 'sources') { renderSources(); renderProxyBox(); }
  if (name === 'alerts') renderAlerts();
}
document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));

// ---- HUD ----
let kpVal = null;
function updateHud() {
  const all = allFeed();
  $('#hud-events').textContent = all.filter((f) => Date.now() - f.t < 86400000).length;
  $('#hud-critical').textContent = all.filter((f) => f.sev >= 3 && Date.now() - f.t < 86400000).length;
  $('#hud-layers').textContent = `${enabled.size}/${LAYERS.length}`;
  $('#hud-alerts').textContent = alerts.log.length; $('#alert-count').textContent = alerts.log.length;
  $('#hud-alerts-wrap').classList.toggle('crit', alerts.log.length > 0);
}
setInterval(() => { $('#clock').textContent = new Date().toISOString().slice(11, 19) + 'Z'; }, 1000);
async function kp() {
  try {
    const { kp: v, t } = await fetchKp(); kpVal = v;
    const g = v >= 9 ? 'G5' : v >= 8 ? 'G4' : v >= 7 ? 'G3' : v >= 6 ? 'G2' : v >= 5 ? 'G1' : '';
    const el = $('#hud-kp'); el.textContent = `Kp ${v.toFixed(1)}${g ? ' ' + g : ''}`; el.className = v >= 5 ? 'hot' : v >= 4 ? 'warm' : '';
    el.title = `Planetary K-index (geomagnetic activity), ${isoUTC(t)}`;
    if (v >= 5) { feedStore.set('aurora', [{ t, title: `Geomagnetic storm ${g} (Kp ${v.toFixed(1)})`, sub: 'NOAA SWPC — aurora visible at lower latitudes; HF radio/GNSS degradation possible', lon: 0, lat: 70, sev: v >= 7 ? 3 : 2, layer: 'aurora' }]); alerts.ingest('kp', feedStore.get('aurora')); }
  } catch { $('#hud-kp').textContent = 'Kp —'; }
}

// ---- Interaction ----
let popup = null;
let hoverIso = null;
map.on('click', async (e) => {
  const feats = map.queryRenderedFeatures(e.point, { layers: [...interactiveLayers.keys()].filter((id) => map.getLayer(id)) });
  if (feats.length) {
    const f = feats[0], def = interactiveLayers.get(f.layer.id);
    const coords = f.geometry.type === 'Point' ? f.geometry.coordinates : [e.lngLat.lng, e.lngLat.lat];
    popup?.remove();
    popup = new maplibregl.Popup({ maxWidth: '340px', closeOnClick: false }).setLngLat(coords).setHTML(`<div class="pop"><div class="pop-layer" style="--c:${def.color}">${esc(def.name)}</div>${def.popup(f.properties)}${feats.length > 1 ? `<div class="muted">+${feats.length - 1} more here — zoom in</div>` : ''}</div>`).addTo(map);
    return;
  }
  popup?.remove(); popup = null;
  const c = map.getLayer('countries-fill') && map.queryRenderedFeatures(e.point, { layers: ['countries-fill'] })[0];
  if (c && countries) openDossier(c.properties.iso3);
});
map.on('mousemove', (e) => {
  const ids = [...interactiveLayers.keys()].filter((id) => map.getLayer(id));
  const hit = map.queryRenderedFeatures(e.point, { layers: ids }).length;
  const c = map.getLayer('countries-fill') && map.queryRenderedFeatures(e.point, { layers: ['countries-fill'] })[0];
  map.getCanvas().style.cursor = hit || c ? 'pointer' : '';
  const iso = c?.properties.iso3 || null;
  if (iso !== hoverIso && map.getLayer('countries-hover')) { hoverIso = iso; map.setFilter('countries-hover', ['==', ['get', 'iso3'], iso || '']); }
  const { lng, lat } = e.lngLat;
  const dms = (v, p, n) => { const a = Math.abs(v), d = Math.floor(a), m = Math.floor((a - d) * 60), s = ((a - d - m / 60) * 3600).toFixed(0); return `${d}°${m}'${s}"${v >= 0 ? p : n}`; };
  $('#coords').textContent = `${lat.toFixed(4)}, ${lng.toFixed(4)}  ·  ${dms(lat, 'N', 'S')} ${dms(lng, 'E', 'W')}${c ? '  ·  ' + c.properties.name : ''}`;
});

async function openDossier(iso3) {
  const rec = countries.byIso3.get(iso3); if (!rec) return;
  showTab('dossier');
  $('#dossier').innerHTML = `<div class="muted">Compiling dossier for ${esc(rec.name)}…</div>`;
  const live = []; for (const [id, data] of layerData) if (enabled.has(id)) for (const f of data.features) live.push([byId[id].name, f]);
  $('#dossier').innerHTML = await dossier(rec, live);
  map.setFilter('countries-select', ['==', ['get', 'iso3'], iso3]);
}

// ---- Proxy settings (Sources tab) ----
function renderProxyBox() {
  const box = $('#proxy-box'); if (!box) return;
  if (box.contains(document.activeElement)) return; // don't clobber typing
  const f = proxy.info?.feeds || {};
  const state = !proxy.url ? '<span class="muted">Not set: free feeds load directly from each provider; KEY layers are unavailable.</span>'
    : proxy.info ? `<span class="ok">Connected · proxy v${esc(proxy.info.version)}</span> · ${['firms', 'acled', 'ais', 'cfradar', 'opensky_auth'].map((k) => `<span class="${f[k] ? 'ok' : 'muted'}">${f[k] ? '✓' : '✗'} ${esc(k)}</span>`).join(' ')}`
      : `<span class="warn">Unreachable: ${esc(proxy.error || 'not checked')}. Falling back to direct fetches.</span>`;
  box.innerHTML = `<h5>Proxy</h5><form id="proxy-form" class="proxy-form"><input name="u" type="url" placeholder="https://osint-globe-proxy.<you>.workers.dev" value="${esc(proxy.url)}" aria-label="Proxy URL"><button>Save</button>${proxy.url ? '<button type="button" id="proxy-clear">Clear</button>' : ''}</form><div class="proxy-state">${state}</div>
    <div class="hint">The proxy (in <code>proxy/</code>) caches every feed at the edge and holds API keys for FIRMS, ACLED, AIS and Cloudflare Radar. See README.</div>`;
  $('#proxy-form').onsubmit = async (e) => { e.preventDefault(); await applyProxy(e.target.u.value); };
  const clr = $('#proxy-clear'); if (clr) clr.onclick = () => applyProxy('');
}
async function applyProxy(u) {
  setProxyUrl(u); document.activeElement?.blur?.();
  if (proxy.url) await probeProxy();
  renderProxyBox(); LAYERS.forEach(renderLayerRow);
  for (const def of LAYERS) if (enabled.has(def.id)) refresh(def);
}

// ---- Alerts ----
const SEV_NAME = ['info', 'low', 'elevated', 'critical'];
function notify(a) {
  updateHud();
  const t = document.createElement('div'); t.className = `toast sev${a.item.sev ?? 0}`;
  t.innerHTML = `<b>${esc(a.rule)}</b><div>${esc(a.item.title)}</div>`;
  t.onclick = () => { map.flyTo({ center: [a.item.lon, a.item.lat], zoom: Math.max(map.getZoom(), 5) }); t.remove(); };
  $('#toasts').prepend(t); setTimeout(() => t.remove(), 12000);
  while ($('#toasts').children.length > 4) $('#toasts').lastChild.remove();
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    try { new Notification(`OSINT Globe — ${a.rule}`, { body: a.item.title, tag: `${a.item.layer}:${a.item.title}` }); } catch { /* unsupported */ }
  }
  if ($('#tab-alerts').classList.contains('active')) renderAlerts();
}
function renderAlerts() {
  const box = $('#alerts'); if (box.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON') return;
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  box.innerHTML = `<h5>Rules <span class="muted">(run in this browser on every refresh; new events only)</span></h5>
    <ul class="rules">${alerts.rules.map((r) => `<li><label><input type="checkbox" data-rule="${esc(r.id)}" ${r.on ? 'checked' : ''}> ${esc(r.name)}</label>
      <span class="muted">${r.layer === '*' ? 'all layers' : esc(byId[r.layer]?.name || r.layer)} · sev ≥ ${esc(SEV_NAME[r.minSev] || r.minSev)}${r.keyword ? ` · /${esc(r.keyword)}/` : ''}${r.near ? ` · ≤ ${esc(r.near.km)} km of ${esc(r.near.lat.toFixed(2))}, ${esc(r.near.lon.toFixed(2))}` : ''}</span>
      <button class="x" data-del="${esc(r.id)}" aria-label="delete rule">✕</button></li>`).join('')}</ul>
    <form id="rule-form" class="rule-form">
      <input name="name" placeholder="Rule name" required>
      <select name="layer"><option value="*">Any layer</option>${LAYERS.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select>
      <select name="sev">${SEV_NAME.map((n, i) => `<option value="${i}" ${i === 2 ? 'selected' : ''}>severity ≥ ${n}</option>`).join('')}</select>
      <input name="kw" placeholder="Keyword or regex (optional)">
      <label class="near"><input type="checkbox" name="near"> within <input name="km" type="number" min="1" value="500" style="width:70px"> km of current map centre</label>
      <button>Add rule</button></form>
    <div class="notif">Desktop notifications: <b>${esc(perm)}</b>${perm === 'default' ? ' <button id="notif-ask">Enable</button>' : ''} <span class="muted">(shown while this tab is in the background)</span></div>
    <h5>Fired (${alerts.log.length})</h5><ul class="alert-log">${alerts.log.length ? alerts.log.map((a, i) => `<li data-ai="${i}" style="--c:${SEV_COL[a.item.sev] || SEV_COL[0]}"><div class="ft"><span class="tag">${esc(a.rule)}</span><time>${timeAgo(a.at)}</time></div><div class="ftitle">${esc(a.item.title)}</div></li>`).join('') : '<li class="empty">Nothing yet. Alerts fire on events that appear after the page loaded.</li>'}</ul>`;
  $('#rule-form').onsubmit = (e) => {
    e.preventDefault(); const f = e.target; const c = map.getCenter();
    alerts.add({ name: f.name.value.trim(), layer: f.layer.value, minSev: +f.sev.value, keyword: f.kw.value.trim(), near: f.near.checked ? { lat: c.lat, lon: c.lng, km: Math.max(1, +f.km.value || 500) } : null });
    renderAlerts();
  };
  const ask = $('#notif-ask'); if (ask) ask.onclick = async () => { await Notification.requestPermission(); renderAlerts(); };
  box.onclick = (e) => {
    const del = e.target.dataset?.del; if (del) { alerts.remove(del); renderAlerts(); return; }
    const li = e.target.closest('li[data-ai]'); if (li) { const a = alerts.log[+li.dataset.ai]; map.flyTo({ center: [a.item.lon, a.item.lat], zoom: Math.max(map.getZoom(), 5) }); }
  };
  box.onchange = (e) => { const id = e.target.dataset?.rule; if (id) alerts.toggle(id, e.target.checked); };
}

// ---- Toolbar ----
function buildToolbar() {
  const bm = $('#basemap'); bm.innerHTML = Object.entries(BASEMAPS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join(''); bm.value = basemap;
  bm.onchange = () => {
    basemap = bm.value; const b = BASEMAPS[basemap];
    map.removeLayer('base'); map.removeSource('base');
    map.addSource('base', { type: 'raster', tiles: b.tiles, tileSize: b.size, attribution: b.attr, maxzoom: b.maxzoom || 19 });
    map.addLayer({ id: 'base', type: 'raster', source: 'base' }, 'end-base'); savePrefs(); // stays below true-color underlays
  };
  const rg = $('#region'); rg.innerHTML = '<option value="">Jump to region…</option>' + Object.entries(REGIONS).map(([k, v]) => `<option ${v ? '' : 'disabled'}>${esc(k)}</option>`).join('');
  rg.onchange = () => { const b = REGIONS[rg.value]; if (b) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, duration: 1800 }); rg.value = ''; };
  $('#proj').onclick = () => { prefs.proj = prefs.proj === 'mercator' ? 'globe' : 'mercator'; map.setProjection({ type: prefs.proj }); $('#proj').textContent = prefs.proj === 'mercator' ? '◎ Globe' : '▭ Flat'; savePrefs(); };
  $('#proj').textContent = prefs.proj === 'mercator' ? '◎ Globe' : '▭ Flat';
  $('#labels').onclick = () => { prefs.labels = prefs.labels === false; map.setLayoutProperty('labels', 'visibility', prefs.labels ? 'visible' : 'none'); savePrefs(); };
  $('#spin').onclick = () => { spinning = !spinning; $('#spin').classList.toggle('active', spinning); if (spinning) spin(); };
  $('#export').onclick = exportSnapshot;
  $('#search').onsubmit = async (e) => {
    e.preventDefault(); const q = $('#q').value.trim(); if (!q) return;
    const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (m) { map.flyTo({ center: [+m[2], +m[1]], zoom: 9 }); return; }
    try {
      const r = await fetchData('nominatim', `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`);
      if (!r[0]) { $('#q').classList.add('bad'); setTimeout(() => $('#q').classList.remove('bad'), 1200); return; }
      const [s, n, w, ea] = r[0].boundingbox.map(Number); map.fitBounds([[w, s], [ea, n]], { padding: 40, maxZoom: 12, duration: 1800 });
    } catch { /* health shows error */ }
  };
  document.addEventListener('keydown', (e) => { if (e.key === '/' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); $('#q').focus(); } });
  const mobile = () => matchMedia('(max-width: 760px)').matches;
  $('#collapse-left').onclick = () => { document.body.classList.toggle(mobile() ? 'show-left' : 'hide-left'); document.body.classList.remove('show-right'); };
  $('#collapse-right').onclick = () => { document.body.classList.toggle(mobile() ? 'show-right' : 'hide-right'); document.body.classList.remove('show-left'); };
}

let spinning = false;
function spin() { if (!spinning) return; const c = map.getCenter(); c.lng -= 2; map.easeTo({ center: c, duration: 1000, easing: (t) => t }); map.once('moveend', () => spinning && spin()); }
map.on('mousedown', () => { if (spinning) { spinning = false; $('#spin').classList.remove('active'); } });

function exportSnapshot() {
  const feats = [];
  for (const [id, data] of layerData) if (enabled.has(id)) for (const f of data.features) feats.push({ ...f, properties: { ...f.properties, _layer: id, _source: byId[id].source.name } });
  const blob = new Blob([JSON.stringify({ type: 'FeatureCollection', generated: new Date().toISOString(), tool: `OSINT Globe v${VERSION}`, features: feats })], { type: 'application/geo+json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `osint-snapshot-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.geojson`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---- Boot ----
buildPanel(); buildToolbar();
map.on('load', async () => {
  map.addImage('plane', planeIcon(), { sdf: true });
  map.addImage('ship', shipIcon(), { sdf: true });
  if (proxy.url) await probeProxy();
  // Ordered creation so layer stacking is deterministic.
  for (const def of LAYERS) if (def.type !== 'raster') ensureLayer(def);
  for (const def of LAYERS) setVisible(def, false);
  const empty = { geojson: { type: 'FeatureCollection', features: [] }, byIso2: new Map(), byIso3: new Map() };
  ctx.countries = loadCountries().catch((err) => { console.warn('countries failed', err); return null; });
  for (const def of LAYERS) if (enabled.has(def.id)) enable(def, true);
  kp(); setInterval(kp, 15 * 60_000);
  countries = await ctx.countries;
  if (!countries) { ctx.countries = Promise.resolve(empty); document.body.classList.add('ready'); return; }
  {
    map.addSource('countries', { type: 'geojson', data: countries.geojson });
    map.addLayer({ id: 'countries-fill', type: 'fill', source: 'countries', paint: { 'fill-color': 'rgba(0,0,0,0)' } }, 'end-countries');
    map.addLayer({ id: 'countries-line', type: 'line', source: 'countries', paint: { 'line-color': '#3d5a73', 'line-width': 0.6, 'line-opacity': 0.8 } }, 'end-countries');
    map.addLayer({ id: 'countries-hover', type: 'line', source: 'countries', filter: ['==', ['get', 'iso3'], ''], paint: { 'line-color': '#9ad1ff', 'line-width': 1.6 } }, 'end-countries');
    map.addLayer({ id: 'countries-select', type: 'line', source: 'countries', filter: ['==', ['get', 'iso3'], ''], paint: { 'line-color': '#00e5ff', 'line-width': 2.5 } }, 'end-countries');
    setHealth('countries', { count: countries.byIso3.size });
    if (choroInd !== 'none') setChoro();
  }
  document.body.classList.add('ready');
});
