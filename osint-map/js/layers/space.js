import { fetchData, setHealth, esc, isoUTC, fc, pt, normLon, loadScript, pointLayers } from '../core.js';

const SATJS = 'https://unpkg.com/satellite.js@5.0.0/dist/satellite.min.js';

/** Split a lon/lat track wherever it crosses the antimeridian. */
function splitTrack(coords) {
  const lines = [[]];
  for (let i = 0; i < coords.length; i++) {
    if (i && Math.abs(coords[i][0] - coords[i - 1][0]) > 180) lines.push([]);
    lines.at(-1).push(coords[i]);
  }
  return { type: 'MultiLineString', coordinates: lines.filter((l) => l.length > 1) };
}

export const iss = {
  id: 'iss', name: 'ISS live position', category: 'Space & Orbit', color: '#00e5ff',
  description: 'International Space Station position every 5 s with the ground track flown since you opened the map.',
  source: { name: 'Where the ISS at? (wheretheiss.at)', home: 'https://wheretheiss.at/w/developer' },
  refreshMs: 5000, defaultOn: true, type: 'geojson', trail: [],
  layers: (id) => [
    { id: `${id}-trail`, type: 'line', source: id, group: 'lines', filter: ['==', ['geometry-type'], 'MultiLineString'], paint: { 'line-color': '#00e5ff', 'line-width': 1.5, 'line-dasharray': [2, 2], 'line-opacity': 0.7 } },
    ...pointLayers(id, { color: '#00e5ff', radius: 7, filter: ['==', ['geometry-type'], 'Point'] }),
  ],
  async fetch() {
    const d = await fetchData(this.id, 'https://api.wheretheiss.at/v1/satellites/25544');
    this.trail.push([d.longitude, d.latitude]);
    if (this.trail.length > 1200) this.trail.shift();
    const feats = [pt(d.longitude, d.latitude, { alt: d.altitude, vel: d.velocity, vis: d.visibility, t: d.timestamp * 1000, foot: d.footprint })];
    if (this.trail.length > 1) feats.unshift({ type: 'Feature', geometry: splitTrack(this.trail), properties: {} });
    return { data: fc(feats) };
  },
  popup: (p) => `<h4>ISS (ZARYA) · NORAD 25544</h4><table><tr><td>Altitude</td><td>${(+p.alt).toFixed(1)} km</td></tr><tr><td>Velocity</td><td>${Math.round(+p.vel).toLocaleString()} km/h</td></tr>
    <tr><td>Lighting</td><td>${esc(p.vis)}</td></tr><tr><td>Footprint</td><td>${Math.round(+p.foot)} km</td></tr><tr><td>Fix</td><td>${isoUTC(+p.t)}</td></tr></table>`,
};

function satGroup(id, name, group, color, radius, description, defaultOn = false) {
  return {
    id, name, category: 'Space & Orbit', color, description, defaultOn, type: 'geojson',
    source: { name: `CelesTrak GP elements (${group}) + SGP4 in-browser`, home: 'https://celestrak.org/NORAD/elements/' },
    refreshMs: group === 'starlink' ? 6000 : 3000, sats: null, tleAt: 0,
    layers: (lid) => [{ id: `${lid}-pt`, type: 'circle', source: lid, group: 'points', interactive: true, paint: { 'circle-radius': radius, 'circle-color': color, 'circle-opacity': 0.9 } }],
    async fetch() {
      await loadScript(SATJS);
      const S = window.satellite;
      if (!this.sats || Date.now() - this.tleAt > 2 * 3600_000) {
        const txt = await fetchData(this.id, `https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=tle`, { as: 'text' });
        const L = txt.trim().split(/\r?\n/);
        const sats = [];
        for (let i = 0; i + 2 < L.length; i += 3) {
          try { sats.push({ name: L[i].trim(), rec: S.twoline2satrec(L[i + 1], L[i + 2]), norad: L[i + 2].slice(2, 7).trim() }); } catch { /* skip bad TLE */ }
        }
        if (!sats.length) throw new Error('no TLEs parsed');
        this.sats = sats; this.tleAt = Date.now();
      } else setHealth(this.id, { status: 'ok' });
      const now = new Date(), gmst = S.gstime(now), feats = [];
      for (const s of this.sats) {
        const pv = S.propagate(s.rec, now);
        if (!pv.position || typeof pv.position === 'boolean') continue;
        const g = S.eciToGeodetic(pv.position, gmst);
        const v = pv.velocity ? Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z) : 0;
        feats.push(pt(normLon(S.degreesLong(g.longitude)), S.degreesLat(g.latitude), { name: s.name, norad: s.norad, alt: g.height, vel: v * 3600 }));
      }
      return { data: fc(feats) };
    },
    popup: (p) => `<h4>${esc(p.name)}</h4><table><tr><td>NORAD ID</td><td>${esc(p.norad)}</td></tr><tr><td>Altitude</td><td>${Math.round(+p.alt).toLocaleString()} km</td></tr>
      <tr><td>Velocity</td><td>${Math.round(+p.vel).toLocaleString()} km/h</td></tr></table><a href="https://celestrak.org/satcat/table-satcat.php?CATNR=${encodeURIComponent(p.norad)}" target="_blank" rel="noopener noreferrer">SATCAT entry ↗</a>`,
  };
}

export const satsVisual = satGroup('sats', 'Satellites (brightest ~150)', 'visual', '#b388ff', 3, 'The brightest objects in orbit (naked-eye visible), positions computed live from orbital elements with SGP4.');
export const satsStations = satGroup('stations', 'Space stations & crewed craft', 'stations', '#00e5ff', 4, 'ISS, Tiangong and visiting vehicles, propagated live.');
export const satsStarlink = satGroup('starlink', 'Starlink constellation', 'starlink', '#e0e0e0', 1.2, 'Every Starlink satellite (thousands), propagated live from CelesTrak elements. Heavy: enable when needed.');

export const aurora = {
  id: 'aurora', name: 'Aurora forecast (OVATION)', category: 'Space & Orbit', color: '#69f0ae',
  description: '30–90 minute aurora probability from NOAA\'s OVATION model, driven by real-time solar-wind data.',
  source: { name: 'NOAA Space Weather Prediction Center', home: 'https://www.swpc.noaa.gov/products/aurora-30-minute-forecast' },
  refreshMs: 10 * 60_000, defaultOn: false, type: 'geojson',
  layers: (id) => [{ id: `${id}-pt`, type: 'circle', source: id, group: 'fill', paint: {
    'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 0, 2, 3, 10, 6, 70], 'circle-blur': 1,
    'circle-color': ['interpolate', ['linear'], ['get', 'p'], 5, '#00c853', 40, '#ffeb3b', 80, '#ff1744'],
    'circle-opacity': ['interpolate', ['linear'], ['get', 'p'], 3, 0.08, 30, 0.35, 80, 0.6] } }],
  async fetch() {
    const d = await fetchData(this.id, 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json');
    const feats = [];
    for (const [lon, lat, p] of d.coordinates || []) if (p >= 3) feats.push(pt(normLon(lon), lat, { p }));
    this.obs = d['Forecast Time'];
    return { data: fc(feats) };
  },
};

function sunPosition(date) {
  const d = date / 86400000 + 2440587.5 - 2451545.0, rad = Math.PI / 180;
  const g = (357.529 + 0.98560028 * d) * rad, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad, e = (23.439 - 0.00000036 * d) * rad;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / rad;
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  return { lon: normLon(ra - gmst * 15), dec };
}

export const terminator = {
  id: 'night', name: 'Day / night terminator', category: 'Space & Orbit', color: '#3949ab',
  description: 'The night side of Earth right now, computed from the Sun\'s position (no network needed).',
  source: { name: 'Computed locally (solar ephemeris)', home: 'https://en.wikipedia.org/wiki/Terminator_(solar)' },
  refreshMs: 60_000, defaultOn: true, type: 'geojson',
  layers: (id) => [{ id: `${id}-fill`, type: 'fill', source: id, group: 'shade', paint: { 'fill-color': '#000814', 'fill-opacity': 0.42 } }],
  async fetch() {
    const { lon: sl, dec } = sunPosition(Date.now()), rad = Math.PI / 180;
    const ring = [];
    for (let lon = -180; lon <= 180; lon += 1) {
      const lat = Math.atan(-Math.cos((lon - sl) * rad) / Math.tan(dec)) / rad;
      ring.push([lon, Math.max(-89.9, Math.min(89.9, lat))]);
    }
    const pole = dec > 0 ? -89.9 : 89.9;
    ring.push([180, pole], [-180, pole], ring[0]);
    setHealth(this.id, { status: 'ok', lastOk: Date.now(), latency: 0 });
    return { data: fc([{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: {} }]) };
  },
};

/** Planetary Kp index for the HUD. Handles both the legacy array-of-arrays and newer object formats. */
export async function fetchKp() {
  const d = await fetchData('kp', 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json');
  const last = d.at(-1);
  const kp = Array.isArray(last) ? parseFloat(last[1]) : parseFloat(last.Kp ?? last.kp_index ?? last.kp);
  const t = Array.isArray(last) ? last[0] : last.time_tag;
  setHealth('kp', { count: 1 });
  return { kp, t: Date.parse(t.endsWith('Z') ? t : t.replace(' ', 'T') + 'Z') };
}
