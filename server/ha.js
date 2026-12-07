// Reading Home Assistant: as a Home Assistant app through the Supervisor (no setup), or from Docker
// with a Home Assistant address and a long-lived access token saved in Settings.
export class HaError extends Error { constructor(m, status = 502) { super(m); this.status = status; } }

export function haClient({ base, token, fetchImpl = fetch }) {
  if (!base || !token) return null;
  const root = base.replace(/\/+$/, "");
  async function get(path) {
    let r;
    try { r = await fetchImpl(`${root}${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(20000) }); }
    catch (e) { throw new HaError(`Couldn't reach Home Assistant at ${root} (${e.cause?.code || e.message})`); }
    if (r.status === 401 || r.status === 403) throw new HaError("Home Assistant didn't accept the access token", 400);
    if (!r.ok) throw new HaError(`Home Assistant answered ${r.status}`);
    return r.json();
  }
  return {
    get,
    state: (entity) => get(`/api/states/${encodeURIComponent(entity)}`),
    states: () => get("/api/states"),
    history: (entity, startIso) => get(`/api/history/period/${encodeURIComponent(startIso)}?filter_entity_id=${encodeURIComponent(entity)}&minimal_response&no_attributes`),
  };
}

const TO_KG = { kg: 1, g: 0.001, lb: 0.45359237, lbs: 0.45359237, st: 6.35029318 };
export const weightUnit = (u) => TO_KG[String(u || "").trim().toLowerCase()] ? String(u).trim().toLowerCase() : null;

// Sensors that look like a body weight: a weight unit or device class, and a value a person could weigh.
export function weightEntities(states) {
  return (states || []).filter((s) => {
    const a = s.attributes || {};
    const unit = weightUnit(a.unit_of_measurement);
    if (!s.entity_id.startsWith("sensor.") || !(unit || a.device_class === "weight")) return false;
    const kg = parseFloat(s.state) * (TO_KG[unit] || 1);
    return !Number.isFinite(kg) || (kg > 20 && kg < 400);
  }).map((s) => ({ entity: s.entity_id, name: s.attributes?.friendly_name || s.entity_id, unit: s.attributes?.unit_of_measurement || "", state: s.state }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// One weight per day (the last reading of the day, in the local time zone), in kg.
export async function weightHistory(client, entity, sinceDate) {
  const cur = await client.state(entity);
  const unit = weightUnit(cur?.attributes?.unit_of_measurement) || "kg";
  const hist = await client.history(entity, new Date(`${sinceDate}T00:00:00`).toISOString());
  const byDay = new Map();
  for (const s of (hist && hist[0]) || []) {
    const v = parseFloat(s.state);
    if (!Number.isFinite(v)) continue;
    const kg = v * TO_KG[unit];
    if (kg <= 20 || kg >= 400) continue;
    const t = new Date(s.last_changed || s.last_updated);
    const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
    byDay.set(day, Math.round(kg * 10) / 10);
  }
  return [...byDay].map(([date, kg]) => ({ date, kg }));
}
