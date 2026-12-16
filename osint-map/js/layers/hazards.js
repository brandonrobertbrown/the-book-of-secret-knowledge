import { fetchData, esc, link, isoUTC, timeAgo, fc, pt, centroid, pointLayers } from '../core.js';

const MAG_COLOR = ['interpolate', ['linear'], ['get', 'mag'], 0, '#7ee787', 3, '#f2cc60', 5, '#ff8c42', 6.5, '#ff3b3b', 8, '#ff00aa'];

export const earthquakes = {
  id: 'quakes', name: 'Earthquakes (24h)', category: 'Natural Hazards', color: '#ff8c42',
  description: 'Every seismic event USGS has recorded in the last 24 hours, worldwide. Sized and colored by magnitude.',
  source: { name: 'USGS Earthquake Hazards Program', home: 'https://earthquake.usgs.gov/earthquakes/feed/' },
  refreshMs: 60_000, defaultOn: true, type: 'geojson',
  layers: (id) => [
    { id: `${id}-halo`, type: 'circle', source: id, group: 'points', paint: { 'circle-color': MAG_COLOR, 'circle-radius': ['interpolate', ['linear'], ['get', 'mag'], 0, 4, 8, 40], 'circle-opacity': 0.15, 'circle-blur': 0.5 } },
    { id: `${id}-pt`, type: 'circle', source: id, group: 'points', interactive: true, paint: { 'circle-color': MAG_COLOR, 'circle-radius': ['interpolate', ['linear'], ['get', 'mag'], 0, 2, 4, 5, 6, 10, 8, 18], 'circle-stroke-color': '#000', 'circle-stroke-width': 0.6, 'circle-opacity': 0.9 } },
  ],
  async fetch() {
    const d = await fetchData(this.id, 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson');
    const feats = d.features.map((f) => ({ ...f, properties: { mag: f.properties.mag ?? 0, place: f.properties.place, time: f.properties.time, depth: f.geometry.coordinates[2], url: f.properties.url, tsunami: f.properties.tsunami, alert: f.properties.alert, felt: f.properties.felt } }));
    const feed = feats.filter((f) => f.properties.mag >= 4).map((f) => ({
      t: f.properties.time, title: `M${f.properties.mag.toFixed(1)} — ${f.properties.place || 'unknown'}`,
      sub: `depth ${f.properties.depth?.toFixed(0)} km${f.properties.tsunami ? ' · TSUNAMI FLAG' : ''}`,
      lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], sev: f.properties.mag >= 6.5 ? 3 : f.properties.mag >= 5.5 ? 2 : 1,
    }));
    return { data: fc(feats), feed };
  },
  popup: (p) => `<h4>M${(+p.mag).toFixed(1)} Earthquake</h4><div>${esc(p.place)}</div>
    <table><tr><td>Time</td><td>${isoUTC(+p.time)} (${timeAgo(+p.time)})</td></tr><tr><td>Depth</td><td>${(+p.depth).toFixed(1)} km</td></tr>
    ${p.felt ? `<tr><td>Felt reports</td><td>${esc(p.felt)}</td></tr>` : ''}${p.alert && p.alert !== 'null' ? `<tr><td>PAGER</td><td>${esc(p.alert)}</td></tr>` : ''}
    ${+p.tsunami ? '<tr><td>Tsunami</td><td class="warn">flag raised</td></tr>' : ''}</table>${link(p.url, 'USGS event page ↗')}`,
  legend: '<span class="ramp" style="background:linear-gradient(90deg,#7ee787,#f2cc60,#ff8c42,#ff3b3b,#ff00aa)"></span><span>M0 → M8+</span>',
};

const EONET_COLORS = { wildfires: '#ff5722', severeStorms: '#4fc3f7', volcanoes: '#e040fb', seaLakeIce: '#b3e5fc', floods: '#2979ff', landslides: '#a1887f', drought: '#ffd54f', dustHaze: '#d7ccc8', earthquakes: '#ff8c42', snow: '#ffffff', tempExtremes: '#ff1744', waterColor: '#26a69a', manmade: '#9e9e9e' };

export const eonet = {
  id: 'eonet', name: 'NASA EONET natural events', category: 'Natural Hazards', color: '#e040fb',
  description: 'Open natural events NASA is tracking: wildfires, storms, volcanoes, sea ice, floods and more.',
  source: { name: 'NASA Earth Observatory Natural Event Tracker', home: 'https://eonet.gsfc.nasa.gov/' },
  refreshMs: 15 * 60_000, defaultOn: true, type: 'geojson',
  layers: (id) => pointLayers(id, { color: ['coalesce', ['get', 'color'], '#e040fb'], radius: 5 }),
  async fetch() {
    const d = await fetchData(this.id, 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=45');
    const feats = [], feed = [];
    for (const e of d.events || []) {
      const g = e.geometry?.[e.geometry.length - 1];
      const c = g && (g.type === 'Point' ? g.coordinates : centroid(g));
      if (!c) continue;
      const cat = e.categories?.[0] || {};
      const t = Date.parse(g.date);
      feats.push(pt(c[0], c[1], { title: e.title, cat: cat.title, color: EONET_COLORS[cat.id] || '#e040fb', date: t, mag: g.magnitudeValue ? `${g.magnitudeValue} ${g.magnitudeUnit}` : '', url: e.sources?.[0]?.url, track: e.geometry.length }));
      feed.push({ t, title: e.title, sub: cat.title, lon: c[0], lat: c[1], sev: cat.id === 'volcanoes' || cat.id === 'severeStorms' ? 2 : 1 });
    }
    return { data: fc(feats), feed };
  },
  popup: (p) => `<h4>${esc(p.title)}</h4><table><tr><td>Category</td><td>${esc(p.cat)}</td></tr><tr><td>Last update</td><td>${isoUTC(+p.date)}</td></tr>
    ${p.mag ? `<tr><td>Magnitude</td><td>${esc(p.mag)}</td></tr>` : ''}<tr><td>Track points</td><td>${esc(p.track)}</td></tr></table>${link(p.url)}`,
  legend: Object.entries({ Wildfire: 'wildfires', Storm: 'severeStorms', Volcano: 'volcanoes', Ice: 'seaLakeIce', Flood: 'floods' }).map(([k, v]) => `<i style="background:${EONET_COLORS[v]}"></i>${k}`).join(' '),
};

const ALERT = { Red: '#ff3b3b', Orange: '#ff9800', Green: '#4caf50' };
const GDACS_TYPE = { EQ: 'Earthquake', TC: 'Tropical cyclone', FL: 'Flood', VO: 'Volcano', DR: 'Drought', WF: 'Wildfire', TS: 'Tsunami' };

export const gdacs = {
  id: 'gdacs', name: 'GDACS disaster alerts', category: 'Natural Hazards', color: '#ff9800',
  description: 'UN/EC Global Disaster Alert and Coordination System — humanitarian impact alerts (green/orange/red).',
  source: { name: 'GDACS (UN OCHA + EU JRC)', home: 'https://www.gdacs.org/' },
  refreshMs: 15 * 60_000, defaultOn: true, type: 'geojson',
  layers: (id) => [
    { id: `${id}-ring`, type: 'circle', source: id, group: 'points', paint: { 'circle-radius': 13, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-width': 2, 'circle-stroke-color': ['get', 'color'] } },
    { id: `${id}-pt`, type: 'circle', source: id, group: 'points', interactive: true, paint: { 'circle-radius': 5, 'circle-color': ['get', 'color'], 'circle-stroke-color': '#000', 'circle-stroke-width': 1 } },
  ],
  async fetch() {
    const day = (ms) => new Date(Date.now() - ms).toISOString().slice(0, 10);
    const d = await fetchData(this.id, `https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ;TC;FL;VO;DR;WF&alertlevel=green;orange;red&fromdate=${day(30 * 86400e3)}&todate=${day(-86400e3)}&pageSize=300&pageNumber=1`);
    const utc = (s) => Date.parse(s && !/Z|[+-]\d\d:?\d\d$/.test(s) ? s + 'Z' : s); // GDACS sends UTC without a zone suffix
    const feats = [], feed = [];
    for (const f of d.features || []) {
      const c = centroid(f.geometry); if (!c) continue;
      if (f.geometry.type !== 'Point') continue;
      const p = f.properties || {};
      if (p.iscurrent === 'false') continue;
      const t = utc(p.fromdate);
      feats.push(pt(c[0], c[1], { name: p.name || p.eventname, type: GDACS_TYPE[p.eventtype] || p.eventtype, alert: p.alertlevel, color: ALERT[p.alertlevel] || '#999', country: p.country, from: t, to: utc(p.todate), sev: p.severitydata?.severitytext, url: p.url?.report }));
      if (p.alertlevel !== 'Green') feed.push({ t, title: `${p.alertlevel} alert: ${p.name || GDACS_TYPE[p.eventtype]}`, sub: p.country || '', lon: c[0], lat: c[1], sev: p.alertlevel === 'Red' ? 3 : 2 });
    }
    return { data: fc(feats), feed };
  },
  popup: (p) => `<h4>${esc(p.name)}</h4><table><tr><td>Type</td><td>${esc(p.type)}</td></tr><tr><td>Alert</td><td style="color:${esc(p.color)}">${esc(p.alert)}</td></tr>
    <tr><td>Country</td><td>${esc(p.country)}</td></tr><tr><td>Window</td><td>${isoUTC(+p.from)} → ${isoUTC(+p.to)}</td></tr>${p.sev ? `<tr><td>Severity</td><td>${esc(p.sev)}</td></tr>` : ''}</table>${link(p.url, 'GDACS report ↗')}`,
  legend: '<i style="background:#ff3b3b"></i>Red <i style="background:#ff9800"></i>Orange <i style="background:#4caf50"></i>Green',
};
