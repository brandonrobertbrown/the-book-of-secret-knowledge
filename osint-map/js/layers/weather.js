import { fetchData, esc, isoUTC, timeAgo, fc, pt, yesterdayUTC, link } from '../core.js';
import { CITIES } from '../data/cities.js';

export const radar = {
  id: 'radar', name: 'Precipitation radar', category: 'Weather & Atmosphere', color: '#4fc3f7',
  description: 'Latest global composite precipitation radar frame (refreshes every 10 min). Coverage depends on national radar networks.',
  source: { name: 'RainViewer', home: 'https://www.rainviewer.com/api.html' },
  refreshMs: 10 * 60_000, defaultOn: false, type: 'raster', opacity: 0.65,
  async tiles() {
    const d = await fetchData(this.id, 'https://api.rainviewer.com/public/weather-maps.json');
    const frame = d.radar?.past?.at(-1);
    if (!frame) throw new Error('no radar frame');
    this.frameTime = frame.time * 1000;
    return { tiles: [`${d.host}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`], maxzoom: 7, tileSize: 256, attribution: 'RainViewer', count: 1 };
  },
  status() { return this.frameTime ? `frame ${timeAgo(this.frameTime)}` : ''; },
};

const gibs = (layer, ext, level) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${yesterdayUTC()}/GoogleMapsCompatible_Level${level}/{z}/{y}/{x}.${ext}`;

export const thermal = {
  id: 'thermal', name: 'Fires / thermal anomalies (VIIRS)', category: 'Weather & Atmosphere', color: '#ff3d00',
  description: 'Satellite-detected active fires and thermal hotspots from the VIIRS sensor on NOAA-20 (previous UTC day). Industrial heat sources such as gas flares also show up.',
  source: { name: 'NASA GIBS / FIRMS (VIIRS NOAA-20 375 m)', home: 'https://firms.modaps.eosdis.nasa.gov/' },
  refreshMs: 3 * 3600_000, defaultOn: false, type: 'raster', opacity: 1,
  async tiles() { return { tiles: [gibs('VIIRS_NOAA20_Thermal_Anomalies_375m_All', 'png', 7)], maxzoom: 7, tileSize: 256, attribution: 'NASA GIBS', count: 1 }; },
};

export const truecolor = {
  id: 'truecolor', name: 'Satellite true color (daily)', category: 'Weather & Atmosphere', color: '#9ccc65',
  description: 'Yesterday\'s whole-Earth VIIRS corrected-reflectance mosaic: clouds, smoke, dust, snow, as photographed from orbit.',
  source: { name: 'NASA GIBS (VIIRS NOAA-20)', home: 'https://worldview.earthdata.nasa.gov/' },
  refreshMs: 6 * 3600_000, defaultOn: false, type: 'raster', opacity: 0.9, under: true,
  async tiles() { return { tiles: [gibs('VIIRS_NOAA20_CorrectedReflectance_TrueColor', 'jpg', 9)], maxzoom: 9, tileSize: 256, attribution: 'NASA GIBS', count: 1 }; },
};

const SEV = { Extreme: '#ff00aa', Severe: '#ff3b3b', Moderate: '#ff9800', Minor: '#f2cc60', Unknown: '#9e9e9e' };
export const nwsAlerts = {
  id: 'nws', name: 'US weather warnings (NWS)', category: 'Weather & Atmosphere', color: '#ff3b3b',
  description: 'Active US National Weather Service warnings and watches that have an explicit polygon (tornado, flood, fire weather, winter storm...).',
  source: { name: 'NOAA National Weather Service', home: 'https://www.weather.gov/documentation/services-web-api' },
  refreshMs: 5 * 60_000, defaultOn: false, type: 'geojson',
  layers: (id) => [
    { id: `${id}-fill`, type: 'fill', source: id, group: 'fill', interactive: true, paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.25 } },
    { id: `${id}-line`, type: 'line', source: id, group: 'lines', paint: { 'line-color': ['get', 'color'], 'line-width': 1.2 } },
  ],
  async fetch() {
    const d = await fetchData(this.id, 'https://api.weather.gov/alerts/active?status=actual&message_type=alert,update', { headers: { Accept: 'application/geo+json' } });
    const feats = (d.features || []).filter((f) => f.geometry).map((f) => {
      const p = f.properties;
      return { type: 'Feature', geometry: f.geometry, properties: { event: p.event, severity: p.severity, color: SEV[p.severity] || SEV.Unknown, headline: p.headline, area: p.areaDesc, sent: Date.parse(p.sent), expires: Date.parse(p.expires), sender: p.senderName } };
    });
    const feed = feats.filter((f) => /Extreme|Severe/.test(f.properties.severity)).map((f) => {
      const c = f.geometry.coordinates[0][0];
      return { t: f.properties.sent, title: f.properties.event, sub: f.properties.area?.slice(0, 80), lon: c[0], lat: c[1], sev: f.properties.severity === 'Extreme' ? 3 : 2 };
    });
    return { data: fc(feats), feed };
  },
  popup: (p) => `<h4>${esc(p.event)}</h4><div>${esc(p.headline)}</div><table><tr><td>Severity</td><td style="color:${esc(p.color)}">${esc(p.severity)}</td></tr>
    <tr><td>Area</td><td>${esc(p.area)}</td></tr><tr><td>Expires</td><td>${isoUTC(+p.expires)}</td></tr><tr><td>Issuer</td><td>${esc(p.sender)}</td></tr></table>`,
  legend: Object.entries(SEV).slice(0, 4).map(([k, v]) => `<i style="background:${v}"></i>${k}`).join(' '),
};

const WMO = { 0: 'Clear', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Rime fog', 51: 'Drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Showers', 81: 'Showers', 82: 'Violent showers', 85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm + hail', 99: 'Thunderstorm + hail' };
const lats = CITIES.map((c) => c[2]).join(','), lons = CITIES.map((c) => c[3]).join(',');

export const cityWeather = {
  id: 'cityweather', name: 'City weather (live)', category: 'Weather & Atmosphere', color: '#ffd54f',
  description: `Current temperature, wind and conditions in ${CITIES.length} major cities, from a blend of national weather models.`,
  source: { name: 'Open-Meteo', home: 'https://open-meteo.com/' },
  refreshMs: 15 * 60_000, defaultOn: false, type: 'geojson',
  layers: (id) => [
    { id: `${id}-pt`, type: 'circle', source: id, group: 'points', interactive: true, paint: {
      'circle-radius': 6, 'circle-stroke-color': '#000', 'circle-stroke-width': 1,
      'circle-color': ['interpolate', ['linear'], ['get', 'temp'], -30, '#7b1fa2', -10, '#3f51b5', 0, '#29b6f6', 10, '#66bb6a', 20, '#ffee58', 30, '#ff9800', 40, '#d50000'] } },
  ],
  async fetch() {
    const d = await fetchData(this.id, `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,weather_code,pressure_msl&timezone=UTC`);
    const arr = Array.isArray(d) ? d : [d];
    const feats = arr.map((r, i) => { const c = CITIES[i], cur = r.current || {}; return pt(c[3], c[2], { city: c[0], cc: c[1], temp: cur.temperature_2m, rh: cur.relative_humidity_2m, wind: cur.wind_speed_10m, gust: cur.wind_gusts_10m, code: cur.weather_code, pres: cur.pressure_msl, t: Date.parse(cur.time + 'Z') }); });
    return { data: fc(feats) };
  },
  popup: (p) => `<h4>${esc(p.city)}, ${esc(p.cc)}</h4><table><tr><td>Conditions</td><td>${esc(WMO[p.code] ?? p.code)}</td></tr><tr><td>Temperature</td><td>${esc(p.temp)} °C</td></tr>
    <tr><td>Humidity</td><td>${esc(p.rh)} %</td></tr><tr><td>Wind / gust</td><td>${esc(p.wind)} / ${esc(p.gust)} km/h</td></tr><tr><td>Pressure</td><td>${esc(p.pres)} hPa</td></tr><tr><td>Observed</td><td>${isoUTC(+p.t)}</td></tr></table>`,
  legend: '<span class="ramp" style="background:linear-gradient(90deg,#7b1fa2,#3f51b5,#29b6f6,#66bb6a,#ffee58,#ff9800,#d50000)"></span><span>-30 → 40 °C</span>',
};

const AQI_STEPS = ['step', ['get', 'aqi'], '#00e400', 51, '#ffff00', 101, '#ff7e00', 151, '#ff0000', 201, '#8f3f97', 301, '#7e0023'];
const aqiLabel = (v) => v == null ? '—' : v <= 50 ? 'Good' : v <= 100 ? 'Moderate' : v <= 150 ? 'Unhealthy (sensitive)' : v <= 200 ? 'Unhealthy' : v <= 300 ? 'Very unhealthy' : 'Hazardous';

export const airQuality = {
  id: 'aqi', name: 'Air quality (US AQI)', category: 'Environment', color: '#00e400',
  description: `Modelled current air quality (US AQI, PM2.5, PM10, NO₂, ozone) in ${CITIES.length} major cities, from the CAMS atmospheric model.`,
  source: { name: 'Open-Meteo Air Quality (Copernicus CAMS)', home: 'https://open-meteo.com/en/docs/air-quality-api' },
  refreshMs: 30 * 60_000, defaultOn: false, type: 'geojson',
  layers: (id) => [{ id: `${id}-pt`, type: 'circle', source: id, group: 'points', interactive: true, paint: { 'circle-radius': ['interpolate', ['linear'], ['get', 'aqi'], 0, 5, 300, 14], 'circle-color': AQI_STEPS, 'circle-opacity': 0.85, 'circle-stroke-color': '#000', 'circle-stroke-width': 1 } }],
  async fetch() {
    const d = await fetchData(this.id, `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats}&longitude=${lons}&current=us_aqi,pm2_5,pm10,nitrogen_dioxide,ozone&timezone=UTC`);
    const arr = Array.isArray(d) ? d : [d];
    const feats = arr.map((r, i) => { const c = CITIES[i], cur = r.current || {}; return pt(c[3], c[2], { city: c[0], cc: c[1], aqi: cur.us_aqi ?? 0, pm25: cur.pm2_5, pm10: cur.pm10, no2: cur.nitrogen_dioxide, o3: cur.ozone }); });
    const feed = feats.filter((f) => f.properties.aqi > 200).map((f) => ({ t: Date.now(), title: `Air quality ${aqiLabel(f.properties.aqi)}: ${f.properties.city}`, sub: `US AQI ${f.properties.aqi} · PM2.5 ${f.properties.pm25} µg/m³`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], sev: f.properties.aqi > 300 ? 2 : 1 }));
    return { data: fc(feats), feed };
  },
  popup: (p) => `<h4>${esc(p.city)}, ${esc(p.cc)}</h4><table><tr><td>US AQI</td><td><b>${esc(p.aqi)}</b> — ${aqiLabel(+p.aqi)}</td></tr><tr><td>PM2.5</td><td>${esc(p.pm25)} µg/m³</td></tr>
    <tr><td>PM10</td><td>${esc(p.pm10)} µg/m³</td></tr><tr><td>NO₂</td><td>${esc(p.no2)} µg/m³</td></tr><tr><td>O₃</td><td>${esc(p.o3)} µg/m³</td></tr></table>${link('https://open-meteo.com/en/docs/air-quality-api', 'model info ↗')}`,
  legend: [['#00e400', 'Good'], ['#ffff00', 'Mod'], ['#ff7e00', 'USG'], ['#ff0000', 'Unhealthy'], ['#8f3f97', 'V.Unh'], ['#7e0023', 'Hazard']].map(([c, l]) => `<i style="background:${c}"></i>${l}`).join(' '),
};
