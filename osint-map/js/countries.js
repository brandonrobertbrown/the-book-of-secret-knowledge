// Country polygons, World Bank choropleths and the country dossier.
import { fetchData, esc, link, pointInGeom } from './core.js';

const NE_URL = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson';
const WB_FIX = { KOS: 'XKX' }; // Natural Earth -> World Bank code differences

export const INDICATORS = {
  none: { label: 'None' },
  'SP.POP.TOTL': { label: 'Population', fmt: (v) => fmtBig(v), log: true },
  'NY.GDP.PCAP.CD': { label: 'GDP per capita (US$)', fmt: (v) => '$' + fmtBig(v), log: true },
  'NY.GDP.MKTP.KD.ZG': { label: 'GDP growth (%)', fmt: (v) => v.toFixed(1) + '%', diverging: true },
  'FP.CPI.TOTL.ZG': { label: 'Inflation (%)', fmt: (v) => v.toFixed(1) + '%', log: false },
  'SP.DYN.LE00.IN': { label: 'Life expectancy', fmt: (v) => v.toFixed(1) + ' yrs' },
  'IT.NET.USER.ZS': { label: 'Internet users (%)', fmt: (v) => v.toFixed(0) + '%' },
  'MS.MIL.XPND.GD.ZS': { label: 'Military spend (% GDP)', fmt: (v) => v.toFixed(2) + '%' },
  'SM.POP.REFG.OR': { label: 'Refugees by origin', fmt: (v) => fmtBig(v), log: true },
  'EG.ELC.ACCS.ZS': { label: 'Electricity access (%)', fmt: (v) => v.toFixed(0) + '%' },
};
export const DOSSIER_INDICATORS = ['SP.POP.TOTL', 'NY.GDP.PCAP.CD', 'NY.GDP.MKTP.KD.ZG', 'FP.CPI.TOTL.ZG', 'SP.DYN.LE00.IN', 'IT.NET.USER.ZS', 'MS.MIL.XPND.GD.ZS', 'SM.POP.REFG.OR'];

export function fmtBig(v) {
  const a = Math.abs(v);
  return a >= 1e12 ? (v / 1e12).toFixed(2) + 'T' : a >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(1) + 'k' : v.toFixed(0);
}

export async function loadCountries() {
  const g = await fetchData('countries', NE_URL);
  const byIso3 = new Map(), byIso2 = new Map();
  for (const f of g.features) {
    const p = f.properties;
    const iso3 = p.ISO_A3_EH !== '-99' ? p.ISO_A3_EH : p.ADM0_A3;
    const rec = { iso3, iso2: p.ISO_A2_EH, wb: WB_FIX[iso3] || iso3, name: p.NAME, centroid: [p.LABEL_X, p.LABEL_Y], geometry: f.geometry };
    f.properties = { iso3, name: p.NAME, v: null };
    byIso3.set(iso3, rec);
    if (p.ISO_A2_EH && p.ISO_A2_EH !== '-99') byIso2.set(p.ISO_A2_EH, rec);
  }
  return { geojson: g, byIso3, byIso2 };
}

const wbCache = new Map();
/** Latest non-empty value per country for one indicator (one request, all countries). */
export async function worldBank(ind) {
  if (wbCache.has(ind)) return wbCache.get(ind);
  const p = fetchData('worldbank', `https://api.worldbank.org/v2/country/all/indicator/${ind}?format=json&mrnev=1&per_page=400`).then((d) => {
    const m = new Map();
    for (const r of d[1] || []) if (r.value != null && r.countryiso3code) m.set(r.countryiso3code, { v: r.value, year: r.date });
    return m;
  });
  wbCache.set(ind, p);
  p.catch(() => wbCache.delete(ind));
  return p;
}

const RAMP = ['#0d2b45', '#203c56', '#544e68', '#8d697a', '#d08159', '#ffaa5e', '#ffd4a3'];
const DIV = ['#b2182b', '#ef8a62', '#fddbc7', '#f7f7f7', '#d1e5f0', '#67a9cf', '#2166ac'];

/** Apply an indicator to the country source and return a legend. */
export async function applyChoropleth(map, countries, ind) {
  const src = map.getSource('countries');
  if (ind === 'none') {
    for (const f of countries.geojson.features) f.properties.v = null;
    src.setData(countries.geojson);
    map.setPaintProperty('countries-fill', 'fill-color', 'rgba(0,0,0,0)');
    return '';
  }
  const meta = INDICATORS[ind];
  const data = await worldBank(ind);
  const vals = [];
  for (const f of countries.geojson.features) {
    const rec = countries.byIso3.get(f.properties.iso3);
    const v = data.get(rec.wb)?.v ?? null;
    f.properties.v = v;
    if (v != null) vals.push(v);
  }
  src.setData(countries.geojson);
  vals.sort((a, b) => a - b);
  const ramp = meta.diverging ? DIV : RAMP;
  let stops;
  if (meta.diverging) stops = [-5, -2, -0.5, 0.5, 2, 5]; // symmetric around 0
  else stops = [1, 2, 3, 4, 5, 6].map((i) => vals[Math.floor((i / 7) * (vals.length - 1))]); // quantiles
  // MapLibre step stops must be strictly ascending: drop repeated quantiles (e.g. many countries at 100%).
  const uniq = []; const cols = [ramp[0]];
  stops.forEach((s, i) => { if (s != null && Number.isFinite(s) && (!uniq.length || s > uniq.at(-1))) { uniq.push(s); cols.push(ramp[i + 1]); } });
  stops = uniq;
  const expr = ['case', ['==', ['get', 'v'], null], 'rgba(60,60,60,0.25)', stops.length ? ['step', ['get', 'v'], cols[0], ...stops.flatMap((s, i) => [s, cols[i + 1]])] : cols[0]];
  map.setPaintProperty('countries-fill', 'fill-color', expr);
  map.setPaintProperty('countries-fill', 'fill-opacity', 0.6);
  const labels = stops.length ? [`< ${meta.fmt(stops[0])}`, ...stops.map((s) => `≥ ${meta.fmt(s)}`)] : ['all values'];
  return `<div class="choro-legend">${cols.map((c, i) => `<span><i style="background:${c}"></i>${esc(labels[i])}</span>`).join('')}<span><i style="background:rgba(60,60,60,.6)"></i>no data</span></div>`;
}

/** Country intelligence dossier: profile, indicators, live events inside borders, encyclopedia summary. */
export async function dossier(rec, liveFeatures) {
  const [rc, wiki, inds] = await Promise.all([
    fetchData('restcountries', `https://restcountries.com/v3.1/alpha/${rec.iso3}?fields=name,capital,region,subregion,languages,currencies,area,borders,flags,timezones`).catch(() => null),
    fetchData('wikipedia', `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(rec.name)}`).catch(() => null),
    Promise.all(DOSSIER_INDICATORS.map((i) => worldBank(i).then((m) => [i, m.get(rec.wb)]).catch(() => [i, null]))),
  ]);
  const counts = {};
  const inside = [];
  for (const [layerName, f] of liveFeatures) {
    if (f.geometry?.type !== 'Point') continue;
    if (pointInGeom(f.geometry.coordinates, rec.geometry)) { counts[layerName] = (counts[layerName] || 0) + 1; inside.push(f); }
  }
  const r = Array.isArray(rc) ? rc[0] : rc;
  const row = (k, v) => (v ? `<tr><td>${esc(k)}</td><td>${v}</td></tr>` : '');
  return `
    <div class="dossier-head">${r?.flags?.svg ? `<img src="${esc(r.flags.svg)}" alt="">` : ''}<div><h3>${esc(r?.name?.official || rec.name)}</h3><div class="muted">${esc(rec.iso3)} · ${esc(r?.region || '')} ${r?.subregion ? '· ' + esc(r.subregion) : ''}</div></div></div>
    <h5>Profile</h5><table>
      ${row('Capital', esc((r?.capital || []).join(', ')))}${row('Area', r?.area ? fmtBig(r.area) + ' km²' : '')}
      ${row('Languages', esc(Object.values(r?.languages || {}).join(', ')))}${row('Currency', esc(Object.values(r?.currencies || {}).map((c) => `${c.name} (${c.symbol || ''})`).join(', ')))}
      ${row('Borders', esc((r?.borders || []).join(' · ')))}${row('Time zones', esc((r?.timezones || []).slice(0, 4).join(', ')))}
    </table>
    <h5>Indicators <span class="muted">(World Bank, latest year)</span></h5><table>
      ${inds.map(([i, x]) => row(INDICATORS[i].label, x ? `${esc(INDICATORS[i].fmt(x.v))} <span class="muted">${esc(x.year)}</span>` : '<span class="muted">n/a</span>')).join('')}
    </table>
    <h5>Live signals inside borders</h5>
    ${Object.keys(counts).length ? `<table>${Object.entries(counts).map(([k, v]) => row(k, String(v))).join('')}</table>` : '<div class="muted">No active point events from enabled layers fall inside this country.</div>'}
    ${wiki?.extract ? `<h5>Summary</h5><p class="wiki">${esc(wiki.extract)}</p>${link(wiki.content_urls?.desktop?.page, 'Wikipedia ↗')}` : ''}
    <h5>Pivot</h5><div class="pivots">
      ${link(`https://www.gdacs.org/Alerts/default.aspx`, 'GDACS')} ${link(`https://reliefweb.int/country/${rec.iso3.toLowerCase()}`, 'ReliefWeb')}
      ${link(`https://ioda.inetintel.cc.gatech.edu/country/${rec.iso2}`, 'IODA')} ${link(`https://radar.cloudflare.com/${rec.iso2?.toLowerCase()}`, 'Cloudflare Radar')}
      ${link(`https://data.worldbank.org/country/${rec.iso3}`, 'World Bank')} ${link(`https://acleddata.com/`, 'ACLED')}
      ${link(`https://news.google.com/search?q=${encodeURIComponent(rec.name)}`, 'News')}
    </div>`;
}
