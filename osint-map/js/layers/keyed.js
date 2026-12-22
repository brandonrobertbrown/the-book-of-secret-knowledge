// Layers whose providers need an API key or a server-side relay. They are served only
// by the OSINT edge proxy (proxy/), which holds the keys as Worker secrets; without a
// proxy they show "requires proxy" in their row and in the Sources tab.
import { proxyFetch, esc, fc, pt, link, timeAgo, isoUTC } from '../core.js';

// ---------- NASA FIRMS ----------
export const firms = {
  id: 'firms', needs: 'firms', name: 'Active fires — points (FIRMS)', category: 'Natural Hazards', color: '#ff6d00',
  description: 'Individual VIIRS (NOAA-20) satellite fire detections from the last 24 h, sized by fire radiative power (MW). Persistent very hot points are often gas flares or industrial sites, not wildfires. Complements the thermal raster layer with clickable detections.',
  source: { name: 'NASA FIRMS (via proxy)', home: 'https://firms.modaps.eosdis.nasa.gov/' },
  refreshMs: 15 * 60_000, defaultOn: false, type: 'geojson',
  layers: (id) => [{ id: `${id}-pt`, type: 'circle', source: id, group: 'points', interactive: true, paint: {
    'circle-color': ['interpolate', ['linear'], ['get', 'frp'], 0, '#ffd180', 20, '#ff9100', 100, '#ff3d00', 500, '#d50000'],
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, ['interpolate', ['linear'], ['get', 'frp'], 0, 1, 500, 4], 8, ['interpolate', ['linear'], ['get', 'frp'], 0, 3, 500, 10]],
    'circle-opacity': 0.85, 'circle-stroke-width': 0 } }],
  async fetch() {
    const d = await proxyFetch(this.id, 'firms', '/v1/firms?src=VIIRS_NOAA20_NRT');
    const feed = d.features.filter((f) => f.properties.frp >= 500).sort((a, b) => b.properties.frp - a.properties.frp).slice(0, 20)
      .map((f) => ({ t: f.properties.t, title: `Intense fire detection — ${Math.round(f.properties.frp)} MW`, sub: `VIIRS ${f.properties.dn === 'N' ? 'night' : 'day'} pass · ${f.geometry.coordinates[1].toFixed(2)}, ${f.geometry.coordinates[0].toFixed(2)}`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], sev: 2 }));
    this.n = d.features.length;
    return { data: d, feed };
  },
  status() { return this.n != null ? `${this.n.toLocaleString()} detections (24h)` : ''; },
  popup: (p) => `<h4>Fire detection</h4><table><tr><td>Radiative power</td><td>${esc(Math.round(+p.frp))} MW</td></tr><tr><td>Detected</td><td>${isoUTC(+p.t)} (${timeAgo(+p.t)})</td></tr>
    <tr><td>Confidence</td><td>${esc({ l: 'low', n: 'nominal', h: 'high' }[p.conf] || p.conf)}</td></tr><tr><td>Pass</td><td>${esc(p.sat)} · ${p.dn === 'N' ? 'night' : 'day'}</td></tr>${p.bt && p.bt !== 'null' ? `<tr><td>Brightness (I4)</td><td>${esc(p.bt)} K</td></tr>` : ''}</table>
    ${link('https://firms.modaps.eosdis.nasa.gov/map/', 'FIRMS fire map ↗')}`,
  legend: '<span class="ramp" style="background:linear-gradient(90deg,#ffd180,#ff9100,#ff3d00,#d50000)"></span><span>0 → 500+ MW</span>',
};

// ---------- ACLED ----------
const ACLED_COL = { 'Battles': '#ff1744', 'Explosions/Remote violence': '#ff9100', 'Violence against civilians': '#d500f9', 'Riots': '#ffea00', 'Protests': '#00b0ff', 'Strategic developments': '#9e9e9e' };
export const acled = {
  id: 'acled', needs: 'acled', name: 'Conflict & protest events (ACLED)', category: 'Geopolitics & Security', color: '#ff1744',
  description: 'Geocoded political violence and protest events from ACLED: battles, explosions and remote violence, violence against civilians, riots, protests and strategic developments, sized by reported fatalities. How recent the data is depends on the ACLED account tier the proxy uses; check "latest event" in this row.',
  source: { name: 'ACLED (via proxy)', home: 'https://acleddata.com/' },
  refreshMs: 60 * 60_000, defaultOn: false, type: 'geojson', days: '30',
  configurable: { key: 'days', label: 'Look-back days (1–90)', placeholder: '30' },
  layers: (id) => [{ id: `${id}-pt`, type: 'circle', source: id, group: 'points', interactive: true, paint: {
    'circle-color': ['match', ['get', 'type'], ...Object.entries(ACLED_COL).flat(), '#bdbdbd'],
    'circle-radius': ['interpolate', ['linear'], ['get', 'fat'], 0, 3, 10, 7, 100, 14],
    'circle-opacity': 0.8, 'circle-stroke-color': '#000', 'circle-stroke-width': 0.5 } }],
  async fetch() {
    const days = Math.min(90, Math.max(1, parseInt(this.days, 10) || 30));
    const d = await proxyFetch(this.id, 'acled', `/v1/acled?days=${days}`);
    let latest = 0;
    const feats = d.features.map((f) => { const t = Date.parse(`${f.properties.date}T12:00:00Z`); latest = Math.max(latest, t || 0); return { ...f, properties: { ...f.properties, t } }; });
    this.latest = latest || null;
    const feed = feats.filter((f) => f.properties.fat >= 1 || f.properties.type === 'Battles').map((f) => ({
      t: f.properties.t, title: `${f.properties.sub || f.properties.type}: ${f.properties.loc}, ${f.properties.country}`,
      sub: `${f.properties.a1 || ''}${f.properties.a2 ? ' vs ' + f.properties.a2 : ''} · ${f.properties.fat} fatalities`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
      sev: f.properties.fat >= 10 ? 3 : f.properties.fat >= 1 ? 2 : 1 }));
    return { data: fc(feats), feed };
  },
  status() { return this.latest ? `latest event ${new Date(this.latest).toISOString().slice(0, 10)}` : ''; },
  popup: (p) => `<h4>${esc(p.sub || p.type)}</h4><div class="muted">${esc(p.type)} · ${esc(p.date)}</div><table><tr><td>Location</td><td>${esc(p.loc)}, ${esc(p.country)}</td></tr>
    <tr><td>Actors</td><td>${esc(p.a1)}${p.a2 ? ' vs ' + esc(p.a2) : ''}</td></tr><tr><td>Fatalities</td><td>${esc(p.fat)}</td></tr><tr><td>Source</td><td>${esc(p.src)}</td></tr></table>
    ${p.notes ? `<p class="notes">${esc(p.notes)}</p>` : ''}<div class="muted">ACLED event ${esc(p.id)}</div>`,
  legend: Object.entries(ACLED_COL).map(([k, c]) => `<span><i style="background:${c}"></i>${esc(k)}</span>`).join(' '),
};

// ---------- AIS vessels ----------
const SHIP_TYPES = [[30, 'Fishing', '#ffee58'], [35, 'Military', '#ff1744'], [36, 'Sailing / pleasure', '#b39ddb'], [50, 'Service (pilot, tug, SAR)', '#80deea'], [60, 'Passenger', '#42a5f5'], [70, 'Cargo', '#66bb6a'], [80, 'Tanker', '#ff7043']];
export const shipType = (t) => {
  t = +t; if (!t) return ['Unknown', '#9e9e9e'];
  if (t === 30) return SHIP_TYPES[0].slice(1); if (t === 35) return SHIP_TYPES[1].slice(1); if (t === 36 || t === 37) return SHIP_TYPES[2].slice(1);
  if (t >= 50 && t < 60) return SHIP_TYPES[3].slice(1); if (t >= 60 && t < 70) return SHIP_TYPES[4].slice(1); if (t >= 70 && t < 80) return SHIP_TYPES[5].slice(1); if (t >= 80 && t < 90) return SHIP_TYPES[6].slice(1);
  return ['Other', '#9e9e9e'];
};
const NAV = ['under way (engine)', 'at anchor', 'not under command', 'restricted manoeuvrability', 'constrained by draught', 'moored', 'aground', 'fishing', 'under way (sail)'];
const MAX_AREA = 3600; // deg² — keeps the relay subscription regional
export const ais = {
  id: 'ais', needs: 'ais', name: 'Ships (AIS live)', category: 'Maritime', color: '#66bb6a',
  description: 'Live vessel positions from terrestrial AIS receivers, colored by ship type and pointed along heading. Coverage is best near coasts and busy straits. The first load of a new area takes a minute while the relay collects positions; zoom to a region (≲ 60°×60°) to load.',
  source: { name: 'aisstream.io (via proxy relay)', home: 'https://aisstream.io/' },
  refreshMs: 60_000, refetchOnMove: true, defaultOn: false, type: 'geojson',
  layers: (id) => [{ id: `${id}-sym`, type: 'symbol', source: id, group: 'points', interactive: true,
    layout: { 'icon-image': 'ship', 'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.3, 10, 0.75], 'icon-rotate': ['coalesce', ['get', 'hdg'], 0], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
    paint: { 'icon-color': ['get', 'color'] } }],
  async fetch(ctx) {
    const [w, s, e, n] = ctx.bounds();
    if ((e - w) * (n - s) > MAX_AREA) { this.note = 'zoom in to load vessels'; return { data: fc([]), feed: [] }; }
    const d = await proxyFetch(this.id, 'ais', `/v1/ais?bbox=${[w, s, e, n].map((x) => x.toFixed(2)).join(',')}`);
    this.note = d.meta ? `relay ${d.meta.status} · ${d.meta.tracked.toLocaleString()} tracked` : '';
    const feats = d.features.map((f) => { const [label, color] = shipType(f.properties.type); return { ...f, properties: { ...f.properties, tlabel: label, color } }; });
    const feed = feats.filter((f) => f.properties.nav === 6 || f.properties.nav === 2).map((f) => ({ t: f.properties.t, title: `Vessel ${NAV[f.properties.nav]}: ${f.properties.name || 'MMSI ' + f.properties.mmsi}`, sub: `${f.properties.tlabel}${f.properties.dest ? ' → ' + f.properties.dest : ''}`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], sev: 2 }));
    return { data: fc(feats), feed };
  },
  status() { return this.note || ''; },
  popup: (p) => `<h4>${esc(p.name || '(unnamed vessel)')}</h4><div class="muted">${esc(p.tlabel)}</div><table><tr><td>MMSI</td><td>${esc(p.mmsi)}</td></tr>
    ${p.imo && p.imo !== 'null' ? `<tr><td>IMO</td><td>${esc(p.imo)}</td></tr>` : ''}${p.call ? `<tr><td>Call sign</td><td>${esc(p.call)}</td></tr>` : ''}
    <tr><td>Speed</td><td>${p.sog != null && p.sog !== 'null' ? esc((+p.sog).toFixed(1)) + ' kn' : '—'}</td></tr><tr><td>Course</td><td>${p.cog != null && p.cog !== 'null' ? Math.round(+p.cog) + '°' : '—'}</td></tr>
    <tr><td>Status</td><td>${esc(NAV[+p.nav] || '—')}</td></tr>${p.dest ? `<tr><td>Destination</td><td>${esc(p.dest)}</td></tr>` : ''}<tr><td>Last report</td><td>${timeAgo(+p.t)}</td></tr></table>
    ${link(`https://www.marinetraffic.com/en/ais/details/ships/mmsi:${encodeURIComponent(p.mmsi)}`, 'MarineTraffic ↗')}`,
  legend: [...SHIP_TYPES.map(([, l, c]) => [l, c]), ['Other / unknown', '#9e9e9e']].map(([l, c]) => `<span><i style="background:${c}"></i>${esc(l)}</span>`).join(' '),
};

export function shipIcon() {
  const s = 40, c = document.createElement('canvas'); c.width = c.height = s;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.beginPath();
  [[20, 2], [30, 16], [30, 36], [10, 36], [10, 16]].forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill();
  return g.getImageData(0, 0, s, s);
}

// ---------- Cloudflare Radar ----------
export const cfradar = {
  id: 'cfradar', needs: 'cfradar', name: 'Internet outages (Cloudflare Radar)', category: 'Infrastructure & Cyber', color: '#f6821f',
  description: 'Verified internet outages from Cloudflare Radar over the last 7 days, with their cause (government-directed shutdown, power outage, cable cut, weather…) and the networks affected. Complements IODA’s automatic detection.',
  source: { name: 'Cloudflare Radar (via proxy)', home: 'https://radar.cloudflare.com/outage-center' },
  refreshMs: 15 * 60_000, defaultOn: false, type: 'geojson',
  layers: (id) => [
    { id: `${id}-pt`, type: 'circle', source: id, group: 'points', interactive: true, paint: { 'circle-color': ['case', ['get', 'ongoing'], '#f6821f', '#8d6e63'], 'circle-radius': 7, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } },
  ],
  async fetch(ctx) {
    const d = await proxyFetch(this.id, 'cfradar', '/v1/cfradar');
    const countries = (await ctx.countries) || { byIso2: new Map() };
    const feats = [], feed = [];
    for (const o of d.outages || []) {
      const t = Date.parse(o.start); const ongoing = !o.end;
      const severe = /GOVERNMENT/i.test(o.cause) || /NATIONWIDE/i.test(o.type);
      (o.locations || []).forEach((code, i) => {
        const c = countries.byIso2.get(code); if (!c) return;
        const [lon, lat] = c.centroid;
        feats.push(pt(lon + i * 0.01, lat, { id: o.id, name: c.name, start: o.start, end: o.end, ongoing, cause: o.cause, type: o.type, scope: o.scope, description: o.description, asns: (o.asns || []).slice(0, 8).join('; '), url: o.url }));
        feed.push({ t, title: `${ongoing ? 'Ongoing' : 'Resolved'} internet outage: ${c.name}`, sub: [o.cause, o.scope || o.type].filter(Boolean).join(' · ').replace(/_/g, ' ').toLowerCase(), lon, lat, sev: ongoing && severe ? 3 : 2 });
      });
    }
    return { data: fc(feats), feed };
  },
  popup: (p) => `<h4>${esc(p.name)} — ${p.ongoing === true || p.ongoing === 'true' ? 'ongoing' : 'resolved'} outage</h4><table><tr><td>Cause</td><td>${esc(String(p.cause).replace(/_/g, ' ').toLowerCase())}</td></tr>
    <tr><td>Type / scope</td><td>${esc([p.type, p.scope].filter((x) => x && x !== 'null').join(' · '))}</td></tr><tr><td>Started</td><td>${esc(p.start)}</td></tr>${p.end && p.end !== 'null' ? `<tr><td>Ended</td><td>${esc(p.end)}</td></tr>` : ''}
    ${p.asns ? `<tr><td>Networks</td><td>${esc(p.asns)}</td></tr>` : ''}</table>${p.description ? `<p class="notes">${esc(p.description)}</p>` : ''}${link(p.url && p.url !== 'null' ? p.url : 'https://radar.cloudflare.com/outage-center', 'details ↗')}`,
  legend: '<span><i style="background:#f6821f"></i>ongoing</span> <span><i style="background:#8d6e63"></i>resolved (7d)</span>',
};
