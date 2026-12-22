import { fetchData, proxyFetch, proxy, setHealth, esc, fc, pt, link } from '../core.js';

const EMERG = { '7500': 'HIJACK', '7600': 'RADIO FAILURE', '7700': 'EMERGENCY' };
const ALT_COLOR = ['case', ['==', ['get', 'isEmerg'], true], '#ff1744', ['==', ['get', 'ground'], true], '#9e9e9e',
  ['interpolate', ['linear'], ['get', 'alt'], 0, '#ffee58', 3000, '#66bb6a', 9000, '#29b6f6', 13000, '#e040fb']];

export const aircraft = {
  id: 'aircraft', name: 'Aircraft (ADS-B)', category: 'Aviation', color: '#29b6f6',
  description: 'Live aircraft transponder positions in the current view, colored by altitude. Emergency squawks (7500/7600/7700) are flagged red and pushed to the feed. Zoom in for denser, cheaper queries.',
  source: { name: 'OpenSky Network (fallback: adsb.lol)', home: 'https://opensky-network.org/' },
  refreshMs: 120_000, refetchOnMove: true, defaultOn: false, type: 'geojson',
  layers: (id) => [{ id: `${id}-sym`, type: 'symbol', source: id, group: 'points', interactive: true,
    layout: { 'icon-image': 'plane', 'icon-size': ['interpolate', ['linear'], ['zoom'], 1, 0.35, 8, 0.8], 'icon-rotate': ['get', 'track'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
    paint: { 'icon-color': ALT_COLOR } }],
  async fetch(ctx) {
    const [w, s, e, n] = ctx.bounds();
    const span = (e - w) * (n - s);
    try {
      const q = span > 20000 ? '' : `?lamin=${s.toFixed(2)}&lomin=${w.toFixed(2)}&lamax=${n.toFixed(2)}&lomax=${e.toFixed(2)}`;
      // Through the proxy, OpenSky calls are cached and can use an authenticated API client (higher quota).
      const d = proxy.info ? await proxyFetch(this.id, 'raw', `/v1/opensky?bbox=${[w, s, e, n].map((x) => x.toFixed(2)).join(',')}`)
        : await fetchData(this.id, `https://opensky-network.org/api/states/all${q}`);
      this.via = proxy.info ? 'OpenSky via proxy' : 'OpenSky';
      return this.build((d.states || []).map((s) => ({ hex: s[0], call: (s[1] || '').trim(), country: s[2], lon: s[5], lat: s[6], alt: s[7] ?? s[13], ground: s[8], vel: s[9], track: s[10] ?? 0, vr: s[11], squawk: s[14] })));
    } catch (err) {
      // Fallback: adsb.lol community feed, radius query around the view centre (max 250 nm).
      const [clon, clat] = ctx.center();
      const d = await fetchData(this.id, `https://api.adsb.lol/v2/point/${clat.toFixed(3)}/${clon.toFixed(3)}/250`);
      this.via = 'adsb.lol (OpenSky unavailable)';
      setHealth(this.id, { note: `OpenSky failed (${err.message}); using adsb.lol` });
      return this.build((d.ac || []).map((a) => ({ hex: a.hex, call: (a.flight || '').trim(), country: a.r || '', lon: a.lon, lat: a.lat, alt: typeof a.alt_baro === 'number' ? a.alt_baro * 0.3048 : 0, ground: a.alt_baro === 'ground', vel: a.gs ? a.gs * 0.5144 : null, track: a.track ?? 0, squawk: a.squawk, type: a.t })));
    }
  },
  build(list) {
    const feats = [], feed = [];
    for (const a of list) {
      if (a.lon == null || a.lat == null) continue;
      const emerg = EMERG[a.squawk] || null;
      feats.push(pt(a.lon, a.lat, { ...a, alt: a.alt ?? 0, ground: !!a.ground, emerg, isEmerg: !!emerg }));
      if (emerg) feed.push({ t: Date.now(), title: `SQUAWK ${a.squawk} ${emerg}: ${a.call || a.hex}`, sub: `${a.country || ''} · ${Math.round(a.alt || 0)} m`, lon: a.lon, lat: a.lat, sev: 3 });
    }
    return { data: fc(feats), feed };
  },
  popup: (p) => `<h4>${esc(p.call || '(no callsign)')}</h4><table><tr><td>ICAO24</td><td>${esc(p.hex)}</td></tr><tr><td>Registry</td><td>${esc(p.country)}</td></tr>
    ${p.type && p.type !== 'undefined' ? `<tr><td>Type</td><td>${esc(p.type)}</td></tr>` : ''}<tr><td>Altitude</td><td>${p.ground === true || p.ground === 'true' ? 'on ground' : Math.round(+p.alt).toLocaleString() + ' m'}</td></tr>
    <tr><td>Speed</td><td>${p.vel && p.vel !== 'null' ? Math.round(+p.vel * 3.6) + ' km/h' : '—'}</td></tr><tr><td>Heading</td><td>${Math.round(+p.track)}°</td></tr>
    <tr><td>Squawk</td><td class="${p.emerg && p.emerg !== 'null' ? 'warn' : ''}">${esc(p.squawk ?? '—')} ${p.emerg && p.emerg !== 'null' ? esc(p.emerg) : ''}</td></tr></table>
    ${link(`https://globe.adsbexchange.com/?icao=${encodeURIComponent(p.hex)}`, 'track on ADSBexchange ↗')}`,
  legend: '<span class="ramp" style="background:linear-gradient(90deg,#ffee58,#66bb6a,#29b6f6,#e040fb)"></span><span>0 → 13 km</span> <i style="background:#ff1744"></i>Emergency',
};
