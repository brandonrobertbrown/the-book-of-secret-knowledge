// AisHub Durable Object: holds one websocket to aisstream.io, subscribed to the
// bounding boxes clients have asked about recently, and keeps the latest position per vessel.
// It disconnects itself when nobody has asked for data for IDLE_MS, so it costs nothing when unused.

const IDLE_MS = 10 * 60_000;      // drop the upstream socket after 10 min without requests
const BOX_TTL_MS = 15 * 60_000;   // forget a requested area after 15 min
const SHIP_TTL_MS = 30 * 60_000;  // forget a vessel not heard from in 30 min
const MAX_BOXES = 8;
const MAX_RETURN = 6000;

/** Snap a bbox outward to a 5° grid so nearby views share one subscription. */
export function snapBox([w, s, e, n]) {
  const f = (x) => Math.floor(x / 5) * 5, c = (x) => Math.ceil(x / 5) * 5;
  return [Math.max(-180, f(w)), Math.max(-90, f(s)), Math.min(180, c(e)), Math.min(90, c(n))];
}
export const inBox = (lon, lat, [w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n;

/** Apply one aisstream message to the ship map. Returns true if a position changed. */
export function applyMessage(ships, msg, now = Date.now()) {
  const meta = msg.MetaData || msg.Metadata || {};
  const mmsi = meta.MMSI ?? meta.MMSI_String;
  if (!mmsi) return false;
  const s = ships.get(mmsi) || { mmsi };
  if (meta.ShipName && meta.ShipName.trim()) s.name = meta.ShipName.trim();
  if (msg.MessageType === 'PositionReport' || msg.MessageType === 'StandardClassBPositionReport') {
    const r = msg.Message?.[msg.MessageType] || {};
    const lat = r.Latitude ?? meta.latitude, lon = r.Longitude ?? meta.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
    Object.assign(s, { lat, lon, sog: r.Sog, cog: r.Cog, hdg: r.TrueHeading === 511 ? null : r.TrueHeading, nav: r.NavigationalStatus, t: now });
    ships.set(mmsi, s);
    return true;
  }
  if (msg.MessageType === 'ShipStaticData') {
    const r = msg.Message?.ShipStaticData || {};
    Object.assign(s, { type: r.Type, dest: (r.Destination || '').trim(), call: (r.CallSign || '').trim(), imo: r.ImoNumber || null });
    if (r.Name && r.Name.trim()) s.name = r.Name.trim();
    ships.set(mmsi, s);
  }
  return false;
}

export function snapshot(ships, bbox, now = Date.now()) {
  const features = [];
  for (const s of ships.values()) {
    if (s.lat == null || now - s.t > SHIP_TTL_MS || !inBox(s.lon, s.lat, bbox)) continue;
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: {
      mmsi: s.mmsi, name: s.name || '', sog: s.sog ?? null, cog: s.cog ?? null, hdg: s.hdg ?? s.cog ?? 0, nav: s.nav ?? null, type: s.type ?? null, dest: s.dest || '', call: s.call || '', imo: s.imo || null, t: s.t } });
    if (features.length >= MAX_RETURN) break;
  }
  return { type: 'FeatureCollection', features };
}

export class AisHub {
  constructor(state, env) {
    this.state = state; this.env = env;
    this.ships = new Map(); this.boxes = new Map(); // key -> {box, at}
    this.ws = null; this.lastReq = 0; this.connecting = null; this.status = 'idle'; this.msgs = 0;
  }

  async fetch(req) {
    const u = new URL(req.url);
    const bbox = (u.searchParams.get('bbox') || '-180,-85,180,85').split(',').map(Number);
    this.lastReq = Date.now();
    const box = snapBox(bbox), key = box.join(',');
    const isNew = !this.boxes.has(key);
    this.boxes.set(key, { box, at: Date.now() });
    this.pruneBoxes();
    try {
      await this.ensureSocket();
      if (isNew) this.subscribe();
    } catch (err) { this.status = `error: ${String(err.message || err).slice(0, 80)}`; }
    await this.state.storage.setAlarm(Date.now() + 60_000);
    const fc = snapshot(this.ships, bbox);
    return new Response(JSON.stringify({ ...fc, meta: { status: this.status, tracked: this.ships.size, areas: this.boxes.size, messages: this.msgs } }),
      { headers: { 'content-type': 'application/json' } });
  }

  pruneBoxes() {
    const now = Date.now();
    for (const [k, v] of this.boxes) if (now - v.at > BOX_TTL_MS) this.boxes.delete(k);
    while (this.boxes.size > MAX_BOXES) this.boxes.delete(this.boxes.keys().next().value);
  }

  async ensureSocket() {
    if (this.ws) return;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      this.status = 'connecting';
      const resp = await fetch('https://stream.aisstream.io/v0/stream', { headers: { Upgrade: 'websocket' } });
      const ws = resp.webSocket;
      if (!ws) throw new Error(`aisstream upgrade failed (HTTP ${resp.status})`);
      ws.accept();
      ws.addEventListener('message', (ev) => {
        try {
          const text = typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data);
          const msg = JSON.parse(text);
          if (msg.error) { this.status = `aisstream: ${String(msg.error).slice(0, 80)}`; return; }
          this.msgs++; applyMessage(this.ships, msg);
        } catch { /* ignore malformed frame */ }
      });
      const drop = () => { this.ws = null; this.status = 'disconnected'; };
      ws.addEventListener('close', drop); ws.addEventListener('error', drop);
      this.ws = ws; this.status = 'live';
      this.subscribe();
    })().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  subscribe() {
    if (!this.ws) return;
    // aisstream bounding boxes are [[lat, lon], [lat, lon]] corner pairs.
    const BoundingBoxes = [...this.boxes.values()].map(({ box: [w, s, e, n] }) => [[s, w], [n, e]]);
    this.ws.send(JSON.stringify({ APIKey: this.env.AISSTREAM_KEY, BoundingBoxes, FilterMessageTypes: ['PositionReport', 'StandardClassBPositionReport', 'ShipStaticData'] }));
  }

  async alarm() {
    const now = Date.now();
    for (const [k, s] of this.ships) if (now - (s.t || 0) > SHIP_TTL_MS) this.ships.delete(k);
    this.pruneBoxes();
    if (now - this.lastReq > IDLE_MS) {
      try { this.ws?.close(1000, 'idle'); } catch { /* already closed */ }
      this.ws = null; this.status = 'idle'; this.boxes.clear();
      return; // no new alarm: sleeps until the next request
    }
    await this.state.storage.setAlarm(now + 60_000);
  }
}
