# OSINT Globe — v0.1

An interactive 3D globe (switchable to a flat map) that pulls **live open-source data straight from public APIs in your browser**. Version 0.1 has 18 live layers in 8 categories, a merged event feed, a country dossier, and a health panel for every source.

No backend, no build step, no API keys. Every request goes from your browser to the data provider.

## Run it

```bash
cd osint-map
python3 -m http.server 8000   # any static server works
# open http://localhost:8000
```

It has to be served over HTTP; opening `index.html` from disk breaks the ES modules. Any static host also works (GitHub Pages, Netlify, an S3 bucket).

## What's on the map

| Category | Layer | Source | Refresh |
|---|---|---|---|
| Natural Hazards | Earthquakes, last 24 h, all magnitudes | USGS | 1 min |
| | Natural events: wildfires, storms, volcanoes, ice, floods | NASA EONET v3 | 15 min |
| | Humanitarian disaster alerts (green/orange/red) | GDACS (UN OCHA + EC JRC) | 15 min |
| Geopolitics & Security | News hotspots: last 250 matching headlines, geolocated by the countries they name. The query can be edited in the UI | GDELT DOC 2.0 | 15 min |
| Infrastructure & Cyber | Country internet outages (BGP, active probing, darknet traffic) | IODA (Georgia Tech) | 10 min |
| Aviation | Live aircraft in the current view, colored by altitude; emergency squawks 7500/7600/7700 are flagged | OpenSky Network, with adsb.lol as fallback | 2 min + on pan |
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

## Analyst features

- **Live feed** (right panel): significant events from every enabled layer, merged and sorted by time. You can filter by time window, severity and text. Click an item to fly to it.
- **Country dossier**: click any country. You get its profile (REST Countries), 8 World Bank indicators, the live events from enabled layers that fall inside its borders (a point-in-polygon check), a Wikipedia summary, and pivot links to ReliefWeb, IODA, Cloudflare Radar, ACLED and news.
- **Sources tab**: status, latency, record count and last error for every feed, plus a roadmap of sources that need keys.
- **Region jump**: preset views for continents and current hotspots (Ukraine, Gaza/Lebanon, Red Sea, Taiwan Strait, Korea, the South China Sea, Hormuz, the Sahel, Kashmir, Sudan).
- **Search**: by place name (OSM Nominatim) or raw `lat,lon`. Press `/` to focus the search box.
- **Basemaps**: dark ops, Esri satellite, light, terrain. You can toggle place labels, the globe/flat projection, and auto-rotate.
- **Export**: download every visible feature as one GeoJSON snapshot, with the source layer and provider tagged on each feature.
- Your view is kept in the URL hash, and layer and basemap choices are saved in `localStorage`.

## Architecture

```
index.html            shell + panels
css/app.css           UI
js/core.js            fetch-with-health, escaping, geometry helpers
js/main.js            map, layer lifecycle, panels, feed, dossier, export
js/countries.js       Natural Earth borders, World Bank choropleths, dossier
js/layers/*.js        one object per data source (the plug-in surface)
js/data/cities.js     sampling points for weather/AQ
test/smoke.mjs        offline end-to-end test with mocked APIs
```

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
- No credentials or keys are used or stored. Nothing leaves your browser except requests to the listed public APIs.

## Testing

```bash
npm i maplibre-gl@5 satellite.js@5            # in any scratch dir
node test/smoke.mjs <that>/node_modules shot.png
```

The test serves the app, mocks every provider **in its current real response format** (checked against the live endpoints on 2026-12-16), enables all layers, and checks rendering, popups, the dossier, sanitisation, the projection toggle and export. It writes `test/SMOKE_RECEIPT_LATEST.json` with the results and a SHA-256 for every source file.

## Known limits (v0.1)

- **OpenSky** lets anonymous users make about 400 calls a day. When it rate-limits, the layer falls back to adsb.lol, which only covers 250 nm around the view centre.
- **GDELT** points mark *countries named in headlines*, not incident coordinates. GDELT's geocoded GEO 2.0 API now returns 404, so v0.1 uses the DOC 2.0 API.
- **City weather and air quality** are model values at 104 sample cities, not a gridded field.
- **NWS** covers the US only, and only alerts that carry a polygon.

## Roadmap (v0.2+)

Shown in the Sources tab: AIS ship tracking (needs a key and a relay), ACLED/UCDP conflict events (key), FIRMS fire vectors (key), Cloudflare Radar BGP/traffic anomalies (token), cyber-threat IOCs by geolocation, IMF PortWatch chokepoint transits, Sentinel imagery change detection. Also planned: a time-slider replay, alert rules ("notify me if M6+ within X km"), and a small optional proxy to cache feeds and hide keys.
