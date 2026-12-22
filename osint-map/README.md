# OSINT Globe — v0.2

An interactive 3D globe (switchable to a flat map) that pulls **live open-source data from public APIs**. Version 0.2 has 22 live layers in 9 categories, a merged event feed, client-side alert rules, a country dossier, and a health panel for every source.

It works two ways:

- **Standalone (no backend, no keys).** Your browser fetches every feed straight from the provider. 18 layers work this way.
- **With the optional edge proxy** (`proxy/`, a Cloudflare Worker that fits the free plan). Every feed is cached at the edge with stale-if-error, so there are no browser CORS or rate-limit problems. The proxy also holds the API keys that unlock 4 more layers: **NASA FIRMS fire points, ACLED conflict events, live AIS ships, and Cloudflare Radar outages**. See [`proxy/README.md`](proxy/README.md).

## Run it

```bash
cd osint-map
python3 -m http.server 8000   # any static server works
# open http://localhost:8000
```

It has to be served over HTTP; opening `index.html` from disk breaks the ES modules. Any static host also works (GitHub Pages, Netlify, an S3 bucket).

To use a proxy, open `http://localhost:8000/?proxy=https://osint-globe-proxy.<you>.workers.dev` once (the setting is remembered), or paste the URL into **Sources → Proxy**. `?proxy=` with an empty value clears it.

## What's on the map

| Category | Layer | Source | Refresh |
|---|---|---|---|
| Natural Hazards | Earthquakes, last 24 h, all magnitudes | USGS | 1 min |
| | Natural events: wildfires, storms, volcanoes, ice, floods | NASA EONET v3 | 15 min |
| | Humanitarian disaster alerts (green/orange/red) | GDACS (UN OCHA + EC JRC) | 15 min |
| | 🔑 Active fire detections as clickable points, sized by radiative power | NASA FIRMS (VIIRS NOAA-20) | 15 min |
| Geopolitics & Security | News hotspots: last 250 matching headlines, geolocated by the countries they name. The query can be edited in the UI | GDELT DOC 2.0 | 15 min |
| | 🔑 Political violence and protest events (battles, explosions, violence against civilians, riots, protests), sized by fatalities; look-back is configurable | ACLED | 1 h |
| Infrastructure & Cyber | Country internet outages (BGP, active probing, darknet traffic) | IODA (Georgia Tech) | 10 min |
| | 🔑 Verified outages with cause (government shutdown, power, cable cut) and affected networks, 7 days | Cloudflare Radar | 15 min |
| Aviation | Live aircraft in the current view, colored by altitude; emergency squawks 7500/7600/7700 are flagged | OpenSky Network (authenticated through the proxy if configured), with adsb.lol as fallback | 2 min + on pan |
| Maritime | 🔑 Live ships in the current region, colored by type, pointed along heading; groundings and "not under command" go to the feed | aisstream.io, through the proxy's relay | 1 min + on pan |
| Weather & Atmosphere | US warning polygons (tornado, flood, fire weather…) | NOAA NWS | 5 min |
| | Global precipitation radar | RainViewer | 10 min |
| | Fires / thermal anomalies (VIIRS 375 m) | NASA GIBS / FIRMS | 3 h |
| | Daily true-color satellite mosaic | NASA GIBS | 6 h |
| | Live weather in 104 cities | Open-Meteo | 15 min |
| Environment | Air quality (US AQI, PM2.5, PM10, NO₂, O₃) in 104 cities | Open-Meteo / Copernicus CAMS | 30 min |
| Space & Orbit | ISS position and ground track | wheretheiss.at | 5 s |
| | Space stations, the ~150 brightest satellites, the full Starlink constellation, propagated live with SGP4 | CelesTrak + satellite.js | 3–6 s |
| | Aurora probability (OVATION) | NOAA SWPC | 10 min |
| | Kp geomagnetic index in the top bar; G1+ storms are pushed to the feed | NOAA SWPC | 15 min |
| | Day/night terminator | Computed locally | 1 min |
| Economy & Society | Country choropleths: population, GDP/capita, growth, inflation, life expectancy, internet use, military spend, refugees, electricity access | World Bank WDI | on demand |

🔑 = needs the proxy with that provider's key. Without it the layer shows a grey **KEY** tag and says why in its row; with it the tag turns green.

## Analyst features

- **Live feed** (right panel): significant events from every enabled layer, merged and sorted by time. You can filter by time window, severity and text. Click an item to fly to it.
- **Country dossier**: click any country. You get its profile (REST Countries), 8 World Bank indicators, the live events from enabled layers that fall inside its borders (a point-in-polygon check), a Wikipedia summary, and pivot links to ReliefWeb, IODA, Cloudflare Radar, ACLED and news.
- **Alerts tab**: rules that run in your browser on every refresh. A rule can filter by layer, minimum severity, keyword or regex, and distance from a point ("within 500 km of the current map centre"). A match shows a toast, increments the ALR counter, is logged in the tab, and raises a desktop notification if you allowed them and the tab is in the background. Events already on the map at load set a silent baseline, so only new events alert. Three rules ship enabled: any critical event, an M6+ earthquake, and an aircraft emergency squawk.
- **Sources tab**: proxy setting and status, plus status, latency, record count, last error and route (direct or proxy) for every feed, and a roadmap of sources still to add.
- **Region jump**: preset views for continents and current hotspots (Ukraine, Gaza/Lebanon, Red Sea, Taiwan Strait, Korea, the South China Sea, Hormuz, the Sahel, Kashmir, Sudan).
- **Search**: by place name (OSM Nominatim) or raw `lat,lon`. Press `/` to focus the search box.
- **Basemaps**: dark ops, Esri satellite, light, terrain. You can toggle place labels, the globe/flat projection, and auto-rotate.
- **Export**: download every visible feature as one GeoJSON snapshot, with the source layer and provider tagged on each feature.
- Your view is kept in the URL hash, and layer and basemap choices are saved in `localStorage`.

## Architecture

```
index.html            shell + panels
css/app.css           UI
js/core.js            fetch-with-health (proxy-aware, direct fallback), escaping, geometry helpers
js/main.js            map, layer lifecycle, panels, feed, alerts UI, dossier, export
js/alerts.js          alert-rule engine (baseline, matching, dedupe)
js/countries.js       Natural Earth borders, World Bank choropleths, dossier
js/layers/*.js        one object per data source (the plug-in surface); keyed.js = proxy-only feeds
js/data/cities.js     sampling points for weather/AQ
test/smoke.mjs        offline end-to-end test with mocked APIs (direct run + proxy run)
proxy/                optional Cloudflare Worker: cache, CORS, keys, AIS relay (own tests)
```

When a proxy is set, `fetchData()` sends any request whose host the proxy allows through `/v1/raw` (the allowed hosts come from the proxy's `/health`). If the proxy fails, it retries directly. Keyed layers call `proxyFetch(id, feed, path)`, which fails with a clear message when there is no proxy, or when the proxy lacks that key.

**To add a data source**, write one object and add it to `LAYERS` in `main.js`. The panel row, refresh timer, health tracking, feed, popups, dossier counts and export all pick it up automatically:

```js
export const myLayer = {
  id: 'mine', name: 'My feed', category: 'Geopolitics & Security', color: '#f0f',
  description: '…', source: { name: 'Provider', home: 'https://…' },
  refreshMs: 300_000, defaultOn: false, type: 'geojson',      // or 'raster' with tiles()
  layers: (id) => pointLayers(id, { color: '#f0f' }),
  async fetch(ctx) { const d = await fetchData(this.id, URL); return { data: fc([...]), feed: [{ t, title, sub, lon, lat, sev }] }; },
  popup: (p) => `<h4>${esc(p.name)}</h4>`,
};
```

## Security

- Every string from an external source is HTML-escaped. Links only render for `http(s)` URLs, so a `javascript:` URL in a feed never becomes clickable. The test suite injects both attacks and checks they're neutralised.
- The browser holds no credentials. Provider keys live only as Cloudflare Worker secrets. The proxy never returns them, `/health` reports only whether each one is set, and error messages redact anything that looks like a key (both are covered by tests).
- The proxy is not an open relay: `/v1/raw` fetches only HTTPS URLs on a fixed host allowlist (no ports, no userinfo), and only `GET` is accepted. Set `ALLOWED_ORIGINS` to lock it to the origin where you host the map.
- Alert rules and the proxy URL are kept in `localStorage` and never sent anywhere.

## Testing

```bash
npm i maplibre-gl@5 satellite.js@5            # in any scratch dir
node test/smoke.mjs <that>/node_modules shot.png
```

The test serves the app and mocks every provider **in its current real response format** (checked against the live endpoints on 2026-12-16). It then runs the app twice:

- **Run A (direct):** rendering, popups, dossier, sanitisation, projection, export. It also has regression checks for the four PR #1 review findings: the aircraft colour expression, duplicate choropleth stops, a raster toggled off mid-load, and basemap order under the true-colour layer. Each check was confirmed to fail when its bug is put back.
- **Run B (`?proxy=`, with the proxy's endpoints mocked):** feeds routed through `/v1/raw`, the four keyed layers, AIS loading only when zoomed in, popup escaping, alert baseline and firing, rule creation, and proxy status.

It writes `test/SMOKE_RECEIPT_LATEST.json` with the results and a SHA-256 for every source file. The proxy has its own unit tests: `cd proxy && npm test`.

## Known limits (v0.2)

- **OpenSky** lets anonymous users make about 400 calls a day. When it rate-limits, the layer falls back to adsb.lol, which only covers 250 nm around the view centre.
- **GDELT** points mark *countries named in headlines*, not incident coordinates. GDELT's geocoded GEO 2.0 API now returns 404, so v0.1 uses the DOC 2.0 API.
- **City weather and air quality** are model values at 104 sample cities, not a gridded field.
- **NWS** covers the US only, and only alerts that carry a polygon.
- **AIS** comes from terrestrial receivers (aisstream.io), so open ocean is sparse. A newly requested area takes about a minute to fill, and the layer loads only below about 60°×60° to keep the relay regional.
- **ACLED** data recency depends on the access tier of the ACLED account the proxy uses. The layer row shows the date of the newest event returned.
- **FIRMS** points include gas flares and industrial heat sources, not just wildfires.
- **Alerts** run only while the page is open. A scheduled server-side alert is on the roadmap.

## Changelog

- **v0.2**:
  - optional edge proxy (cache, stale-if-error, CORS, server-side keys, AIS relay);
  - 4 keyed layers (FIRMS points, ACLED, AIS, Cloudflare Radar);
  - authenticated OpenSky through the proxy;
  - client-side alert rules with toasts and desktop notifications;
  - fixes for the four PR #1 review findings.
- **v0.1**: 18 keyless live layers, feed, dossier, sources panel, export.

## Roadmap (v0.3+)

- Time-slider replay: the proxy keeps hourly snapshots in R2/KV, and the client scrubs through them.
- Server-side scheduled alerts (a Worker cron that sends to email, ntfy or Telegram).
- Still listed in the Sources tab: UCDP GED, BGP hijacks, cyber-threat IOCs by geolocation, IMF PortWatch chokepoint transits, Sentinel imagery change detection.
