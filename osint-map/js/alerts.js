// Client-side alert rules. Rules run on every feed update in this browser; matches go to the
// Alerts tab, a toast, and (if permitted) a desktop notification. Nothing leaves the browser.

const KEY = 'osint.alerts';
const DEFAULT_RULES = [
  { id: 'r-critical', name: 'Any critical event (severity 3)', on: true, layer: '*', minSev: 3, keyword: '', near: null },
  { id: 'r-quake', name: 'Earthquake M6+', on: true, layer: 'quakes', minSev: 0, keyword: '^M[6-9]\\.', near: null },
  { id: 'r-squawk', name: 'Aircraft emergency squawk', on: true, layer: 'aircraft', minSev: 3, keyword: '', near: null },
];

export const haversineKm = (a, b) => {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** Does a feed item match a rule? keyword is a case-insensitive regex (falls back to plain text if invalid). */
export function matches(rule, item) {
  if (!rule.on) return false;
  if (rule.layer && rule.layer !== '*' && rule.layer !== item.layer) return false;
  if ((item.sev ?? 0) < (rule.minSev ?? 0)) return false;
  if (rule.keyword) {
    const text = `${item.title} ${item.sub || ''}`;
    let re; try { re = new RegExp(rule.keyword, 'i'); } catch { re = null; }
    if (re ? !re.test(text) : !text.toLowerCase().includes(rule.keyword.toLowerCase())) return false;
  }
  if (rule.near && Number.isFinite(item.lon) && Number.isFinite(item.lat)) {
    if (haversineKm([rule.near.lon, rule.near.lat], [item.lon, item.lat]) > rule.near.km) return false;
  } else if (rule.near) return false;
  return true;
}

// Title only: several layers stamp items with "now", so a timestamp would re-fire the same event every refresh.
export const itemKey = (f) => `${f.layer}|${f.title}`;

export class AlertEngine {
  constructor({ onAlert } = {}) {
    this.rules = load();
    this.seen = new Set();
    this.baselined = new Set(); // layers whose first batch was absorbed silently
    this.log = [];
    this.onAlert = onAlert || (() => {});
  }
  save() { localStorage.setItem(KEY, JSON.stringify(this.rules)); }
  add(rule) { this.rules.push({ id: `r-${Date.now().toString(36)}`, on: true, layer: '*', minSev: 0, keyword: '', near: null, ...rule }); this.save(); }
  remove(id) { this.rules = this.rules.filter((r) => r.id !== id); this.save(); }
  toggle(id, on) { const r = this.rules.find((x) => x.id === id); if (r) { r.on = on; this.save(); } }

  /**
   * Feed one layer's current items. The first batch per layer only sets the baseline (so a page
   * load does not fire alerts for everything already on the map); later new items are checked.
   */
  ingest(layer, items) {
    const fresh = [];
    for (const f of items) { const k = itemKey(f); if (!this.seen.has(k)) { this.seen.add(k); fresh.push(f); } }
    if (!this.baselined.has(layer)) { this.baselined.add(layer); return []; }
    const hits = [];
    for (const f of fresh) {
      const rule = this.rules.find((r) => matches(r, f));
      if (rule) { const a = { at: Date.now(), rule: rule.name, item: f }; this.log.unshift(a); hits.push(a); this.onAlert(a); }
    }
    this.log.length = Math.min(this.log.length, 200);
    return hits;
  }
}

function load() {
  try { const r = JSON.parse(localStorage.getItem(KEY)); if (Array.isArray(r)) return r; } catch { /* reset */ }
  return DEFAULT_RULES.map((r) => ({ ...r }));
}
