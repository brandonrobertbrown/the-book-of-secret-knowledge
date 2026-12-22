# OSINT Globe edge proxy

An **optional** Cloudflare Worker for OSINT Globe. The map works without it. With it:

- **Every feed is cached at the edge.** A cache entry is fresh for the source's update interval, and the last good copy is kept for 7 days and served if the provider goes down (stale-if-error). Many viewers then cost one upstream call, and browser CORS and rate-limit problems disappear.
- **API keys stay server-side** as Worker secrets. They unlock four layers:

| Route | Feed | Secret(s) | Where to get it (free) |
|---|---|---|---|
| `/v1/firms` | NASA FIRMS VIIRS fire detections, 24 h, as GeoJSON | `FIRMS_MAP_KEY` | https://firms.modaps.eosdis.nasa.gov/api/map_key/ |
| `/v1/acled?days=N` | ACLED events, last N days (1–90), as GeoJSON | `ACLED_EMAIL`, `ACLED_PASSWORD` | https://acleddata.com/register/ (OAuth password grant) |
| `/v1/ais?bbox=w,s,e,n` | Live vessel positions (Durable Object relay) | `AISSTREAM_KEY` | https://aisstream.io/apikeys |
| `/v1/cfradar` | Cloudflare Radar outage annotations, 7 days | `CF_RADAR_TOKEN` | Cloudflare dashboard → API token with *Account → Radar → Read* |
| `/v1/opensky?bbox=…` | OpenSky states; authenticated if set, anonymous otherwise | `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET` (optional) | https://opensky-network.org → Account → API client |
| `/v1/raw?u=<url>` | Cached GET passthrough for the keyless feeds, on a fixed host allowlist | none | none |
| `/health` | Version, which feeds are configured (true/false only), allowed hosts | none | none |

Every secret is optional. A route whose key is missing answers `501`, and the map shows that layer as unavailable.

## Deploy

On Cloudflare's free Workers plan this costs nothing. SQLite-backed Durable Objects, which the AIS relay uses, are included in that plan.

```bash
cd osint-map/proxy
npm install
npx wrangler login
npx wrangler deploy                      # prints https://osint-globe-proxy.<you>.workers.dev
npx wrangler secret put FIRMS_MAP_KEY    # repeat for the keys you have
```

Then open the map with `?proxy=https://osint-globe-proxy.<you>.workers.dev`, or paste that URL into **Sources → Proxy**. The Sources tab shows ✓/✗ for each configured feed.

**Lock it down:** in `wrangler.toml`, set `ALLOWED_ORIGINS` to the origin where you host the map (e.g. `https://you.github.io`) and redeploy. With the default `*`, any website can use your proxy, and so spend your provider quotas.

## How the AIS relay works

Browsers can't connect to aisstream.io directly: the API key would be exposed, and the service doesn't allow browser connections. Instead, one Durable Object (`AisHub`) keeps a single websocket to aisstream. It subscribes to the areas clients have asked about in the last 15 minutes, at most 8 areas, each snapped to a 5° grid. It stores each vessel's latest position and static data (name, type, destination), and returns the vessels inside the requested box.

After 10 minutes without a request it closes the websocket, clears its subscriptions and stops scheduling alarms. It costs nothing while nobody is looking.

## Security notes

- `/v1/raw` is **not** an open proxy: it fetches HTTPS only, only from the hosts in `RAW_HOSTS`, with no custom ports and no `user:pass@`.
- Only `GET` and `OPTIONS` are accepted.
- Secrets are read from `env` at request time. They are never logged or returned. Error messages pass through `redact()`, which masks any run of 20 or more key-like characters, so a provider error that echoes a URL with a key in it does not leak the key.

## Test

```bash
npm test    # node --test, no Cloudflare account needed (caches/fetch/websocket are faked)
```

The tests cover:
- caching and cache hits, and stale-if-error;
- the allowlist refusals (off-list host, http, port, userinfo, cloud metadata IP);
- CORS: locked origins, preflight, refusing non-GET;
- `/health` never echoing secrets, and key redaction in errors;
- FIRMS CSV parsing, ACLED OAuth and token reuse, Radar normalisation, OpenSky authenticated and anonymous;
- the AIS message parser, and the Durable Object's subscribe, collect, return and idle-shutdown cycle.

`npx wrangler deploy --dry-run` builds the bundle and checks the config without deploying.
