import { fetchData, esc, safeUrl, fc, pt, link } from '../core.js';

// Headline -> country geolocation. NE names are matched automatically; these add common
// short forms, demonyms and capitals that headlines actually use.
const ALIASES = {
  USA: ['United States', 'U.S.', 'US', 'American', 'Pentagon', 'White House'], GBR: ['United Kingdom', 'Britain', 'British', 'UK'],
  RUS: ['Russia', 'Russian', 'Kremlin', 'Moscow'], UKR: ['Ukraine', 'Ukrainian', 'Kyiv'], ISR: ['Israel', 'Israeli', 'IDF'],
  PSE: ['Gaza', 'Palestinian', 'West Bank', 'Hamas'], IRN: ['Iran', 'Iranian', 'Tehran'], CHN: ['China', 'Chinese', 'Beijing'],
  TWN: ['Taiwan', 'Taiwanese', 'Taipei'], PRK: ['North Korea', 'North Korean', 'Pyongyang'], KOR: ['South Korea', 'South Korean', 'Seoul'],
  SYR: ['Syria', 'Syrian', 'Damascus'], YEM: ['Yemen', 'Yemeni', 'Houthi', 'Houthis'], LBN: ['Lebanon', 'Lebanese', 'Hezbollah', 'Beirut'],
  SDN: ['Sudan', 'Sudanese', 'Khartoum', 'Darfur'], SSD: ['South Sudan'], IND: ['India', 'Indian', 'New Delhi'], PAK: ['Pakistan', 'Pakistani', 'Islamabad'],
  AFG: ['Afghanistan', 'Afghan', 'Taliban', 'Kabul'], IRQ: ['Iraq', 'Iraqi', 'Baghdad'], SAU: ['Saudi', 'Riyadh'], TUR: ['Turkey', 'Türkiye', 'Turkish', 'Ankara'],
  COD: ['DR Congo', 'DRC', 'Democratic Republic of Congo', 'Kinshasa', 'Goma'], CAF: ['Central African Republic'], BIH: ['Bosnia'],
  MMR: ['Myanmar', 'Burma', 'Burmese'], PHL: ['Philippines', 'Philippine', 'Filipino', 'Manila'], MEX: ['Mexico', 'Mexican'], FRA: ['France', 'French', 'Paris'],
  DEU: ['Germany', 'German', 'Berlin'], JPN: ['Japan', 'Japanese', 'Tokyo'], NGA: ['Nigeria', 'Nigerian'], ETH: ['Ethiopia', 'Ethiopian'], SOM: ['Somalia', 'Somali', 'Al-Shabaab'],
  VEN: ['Venezuela', 'Venezuelan', 'Caracas'], COL: ['Colombia', 'Colombian'], HTI: ['Haiti', 'Haitian'], BRA: ['Brazil', 'Brazilian'], EGY: ['Egypt', 'Egyptian', 'Cairo'],
  LBY: ['Libya', 'Libyan', 'Tripoli'], MLI: ['Mali', 'Malian'], BFA: ['Burkina Faso'], NER: ['Niger'], KEN: ['Kenya', 'Kenyan', 'Nairobi'], BGD: ['Bangladesh', 'Bangladeshi', 'Dhaka'],
  ARM: ['Armenia', 'Armenian'], AZE: ['Azerbaijan', 'Azerbaijani'], GEO: ['Georgia'], SRB: ['Serbia', 'Serbian'], POL: ['Poland', 'Polish'], CUB: ['Cuba', 'Cuban'],
};

function buildMatchers(countries) {
  const pats = [];
  for (const [iso3, rec] of countries.byIso3) {
    const names = new Set([rec.name, ...(ALIASES[iso3] || [])]);
    for (const n of names) if (n && !/\./.test(n.replace(/U\.S\./, ''))) pats.push([n, iso3]); // skip NE abbreviations like "Dem. Rep."
  }
  pats.push(['U.S.', 'USA']);
  pats.sort((a, b) => b[0].length - a[0].length); // longest first: "South Sudan" before "Sudan"
  return pats.map(([n, iso3]) => {
    const e = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const short = n.length <= 3; // US, UK, DRC, IDF: case-sensitive to avoid "us"
    return { iso3, re: new RegExp(`(^|[^\\p{L}])${e}(?=$|[^\\p{L}])`, short ? 'gu' : 'giu') };
  });
}

export const gdelt = {
  id: 'gdelt', name: 'News hotspots (GDELT)', category: 'Geopolitics & Security', color: '#ff5252',
  description: 'The latest 250 English-language news articles worldwide (last 24 h) matching the query below, geolocated by the countries named in each headline. Bubble size = number of headlines. GDELT monitors news in 100+ languages; these are media mentions, not verified incidents.',
  source: { name: 'GDELT Project DOC 2.0 API', home: 'https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/' },
  refreshMs: 15 * 60_000, defaultOn: true, type: 'geojson',
  query: '(airstrike OR missile OR drone OR shelling OR clashes OR militants OR protest OR riot OR coup OR explosion OR troops)',
  configurable: { key: 'query', label: 'GDELT query', placeholder: 'e.g. (cyberattack OR ransomware)' },
  layers: (id) => [
    { id: `${id}-halo`, type: 'circle', source: id, group: 'points', paint: { 'circle-color': '#ff5252', 'circle-opacity': 0.13, 'circle-radius': ['interpolate', ['linear'], ['sqrt', ['get', 'count']], 1, 10, 10, 46] } },
    { id: `${id}-pt`, type: 'circle', source: id, group: 'points', interactive: true, paint: { 'circle-color': '#ff5252', 'circle-stroke-color': '#000', 'circle-stroke-width': 0.8, 'circle-radius': ['interpolate', ['linear'], ['sqrt', ['get', 'count']], 1, 3.5, 10, 15] } },
  ],
  async fetch(ctx) {
    const q = `${this.query} sourcelang:english`;
    const d = await fetchData(this.id, `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(q)}&mode=ArtList&format=json&maxrecords=250&timespan=24h&sort=DateDesc`);
    const countries = (await ctx.countries) || { byIso3: new Map() };
    if (!this.matchers || this.matchers.n !== countries.byIso3.size) { this.matchers = buildMatchers(countries); this.matchers.n = countries.byIso3.size; }
    const agg = new Map();
    for (const a of d.articles || []) {
      let title = a.title || '';
      const hit = new Set();
      for (const { iso3, re } of this.matchers) {
        re.lastIndex = 0;
        if (re.test(title)) { hit.add(iso3); re.lastIndex = 0; title = title.replace(re, (m, p1) => p1 + ' '.repeat(m.length - p1.length)); }
      }
      const t = Date.parse(String(a.seendate).replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, '$1-$2-$3T$4:$5:$6Z'));
      for (const iso3 of hit) {
        const g = agg.get(iso3) || { n: 0, arts: [], last: 0 };
        g.n++; g.last = Math.max(g.last, t || 0);
        if (g.arts.length < 8) g.arts.push([a.url, a.title, a.domain]);
        agg.set(iso3, g);
      }
    }
    const feats = [], feed = [];
    for (const [iso3, g] of agg) {
      const rec = countries.byIso3.get(iso3); if (!rec) continue;
      const [lon, lat] = rec.centroid;
      feats.push(pt(lon, lat, { name: rec.name, count: g.n, last: g.last, arts: JSON.stringify(g.arts) }));
      if (g.n >= 5) feed.push({ t: g.last || Date.now(), title: `News focus: ${rec.name} (${g.n} headlines)`, sub: g.arts[0]?.[1]?.slice(0, 90) || '', lon, lat, sev: g.n >= 20 ? 2 : 1 });
    }
    this.articles = (d.articles || []).length;
    return { data: fc(feats), feed };
  },
  status() { return this.articles != null ? `${this.articles} articles scanned` : ''; },
  popup(p) {
    let arts = []; try { arts = JSON.parse(p.arts); } catch { /* ignore */ }
    return `<h4>${esc(p.name)}</h4><div>${esc(p.count)} matching headlines in last 24 h</div><ul class="arts">${arts.map(([u, t, dm]) => (safeUrl(u) ? `<li>${link(u, t || u)} <span class="muted">${esc(dm || '')}</span></li>` : '')).join('')}</ul>`;
  },
};

export const ioda = {
  id: 'ioda', name: 'Internet outages (IODA)', category: 'Infrastructure & Cyber', color: '#ffab40',
  description: 'Country-level internet connectivity disruptions in the last 24 h, detected from BGP routing, active probing and darknet traffic. Often the first signal of shutdowns, cable cuts, power failures or conflict.',
  source: { name: 'IODA — Georgia Tech Internet Intelligence Lab', home: 'https://ioda.inetintel.cc.gatech.edu/' },
  refreshMs: 10 * 60_000, defaultOn: true, type: 'geojson',
  layers: (id) => [
    { id: `${id}-ring`, type: 'circle', source: id, group: 'points', paint: { 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ffab40', 'circle-stroke-width': 2, 'circle-radius': ['interpolate', ['linear'], ['get', 'logscore'], 0, 8, 12, 30] } },
    { id: `${id}-pt`, type: 'circle', source: id, group: 'points', interactive: true, paint: { 'circle-color': '#ffab40', 'circle-radius': 4, 'circle-stroke-color': '#000', 'circle-stroke-width': 1 } },
  ],
  async fetch(ctx) {
    const until = Math.floor(Date.now() / 1000), from = until - 86400;
    const d = await fetchData(this.id, `https://api.ioda.inetintel.cc.gatech.edu/v2/outages/summary?from=${from}&until=${until}&entityType=country&limit=200`);
    const countries = (await ctx.countries) || { byIso2: new Map() };
    const feats = [], feed = [];
    for (const r of d.data || []) {
      const c = countries.byIso2.get(r.entity?.code);
      if (!c) continue;
      const score = r.scores?.overall || 0;
      const [lon, lat] = c.centroid;
      feats.push(pt(lon, lat, { name: r.entity.name, code: r.entity.code, score, logscore: Math.log10(score + 1), events: r.event_cnt, signals: Object.keys(r.scores || {}).filter((k) => k !== 'overall').join(', ') }));
      if (score > 1e5) feed.push({ t: Date.now() - 2, title: `Internet disruption: ${r.entity.name}`, sub: `IODA score ${Math.round(score).toLocaleString()} · ${r.event_cnt} events (24h)`, lon, lat, sev: score > 1e7 ? 3 : 2 });
    }
    return { data: fc(feats), feed };
  },
  popup: (p) => `<h4>${esc(p.name)} — connectivity disruption</h4><table><tr><td>IODA score (24h)</td><td>${Math.round(+p.score).toLocaleString()}</td></tr><tr><td>Events</td><td>${esc(p.events)}</td></tr><tr><td>Signals</td><td>${esc(p.signals)}</td></tr></table>
    ${link(`https://ioda.inetintel.cc.gatech.edu/country/${encodeURIComponent(p.code)}`, 'IODA dashboard ↗')}`,
};
