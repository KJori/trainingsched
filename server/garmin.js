// Garmin Connect Personal API: each person makes their own key in Garmin Connect (web) → Settings → Personal API Key.
// The key is swapped for an access token that lasts 24 hours; with it we read the activity list and download
// each activity's original FIT file. Read-only: nothing is ever sent to Garmin.
import { parseAny, summarize } from "./files.js";

export const GARMIN_BASE = (process.env.GARMIN_BASE_URL || "https://personal.connectapi.garmin.com").replace(/\/+$/, "");

export class GarminError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

const TYPE = [
  [/trail_running|treadmill|track_running|running|indoor_running|ultra/, "run"],
  [/cycling|biking|ride|bmx|gravel|virtual_ride|indoor_cycling|e_bike/, "ride"],
  [/climb|boulder/, "climb"],
  [/swim/, "swim"],
  [/walk|hik/, "walk"],
  [/strength|fitness_equipment|hiit|yoga|pilates|cardio|training/, "strength"],
];
export function sportFromType(typeKey = "") {
  for (const [re, s] of TYPE) if (re.test(typeKey)) return s;
  return "other";
}

export function garminClient(apiKey, base = GARMIN_BASE, fetchImpl = fetch) {
  let token = null, tokenAt = 0;
  async function getToken() {
    if (token && Date.now() - tokenAt < 23 * 3600e3) return token;
    const r = await fetchImpl(`${base}/personalapitoken-service/personal-api/personal-api-key/token`, { method: "POST", headers: { authorization: `ApiKey ${apiKey}` } });
    const text = await r.text();
    if (r.status === 401 || r.status === 403) throw new GarminError("Garmin didn't accept the API key. It may have expired: make a new one in Garmin Connect → Settings → Personal API Key.", r.status);
    if (!r.ok) throw new GarminError(`Garmin's token service answered ${r.status}`, r.status);
    let t = text.trim();
    try { const j = JSON.parse(t); t = j.access_token || j.accessToken || j.token || (typeof j === "string" ? j : ""); } catch {}
    if (!t) throw new GarminError("Garmin sent an empty token");
    token = t; tokenAt = Date.now();
    return token;
  }
  async function get(path, { binary = false, retried = false } = {}) {
    const r = await fetchImpl(`${base}${path}`, { headers: { authorization: `Bearer ${await getToken()}`, accept: binary ? "*/*" : "application/json" } });
    if (r.status === 401 && !retried) { token = null; return get(path, { binary, retried: true }); }
    if (r.status === 429) throw new GarminError("Garmin asked us to slow down; trying again later", 429);
    if (!r.ok) throw new GarminError(`Garmin answered ${r.status} for ${path.split("?")[0]}`, r.status);
    return binary ? Buffer.from(await r.arrayBuffer()) : r.json();
  }
  return {
    getToken,
    listActivities: (start, limit) => get(`/activitylist-service/activities/search/activities?start=${start}&limit=${limit}`),
    downloadFit: (id) => get(`/download-service/files/activity/${encodeURIComponent(id)}`, { binary: true }),
    weights: (from, to) => get(`/weight-service/weight/range/${from}/${to}`),
  };
}

// One activity from the list, plus what its FIT file adds (heart rate and power histograms, the chart).
export async function toActivity(item, client) {
  const sport = sportFromType(item.activityType?.typeKey || "");
  const local = String(item.startTimeLocal || item.startTimeGMT || "");
  const a = {
    id: `g${item.activityId}`, source: "garmin", extId: String(item.activityId),
    name: item.activityName || "", date: local.slice(0, 10), start: local.slice(11, 16),
    sport, typeKey: item.activityType?.typeKey || "",
    indoor: /indoor|virtual|treadmill|trainer/.test(item.activityType?.typeKey || ""),
    durationS: Math.round(item.elapsedDuration || item.duration || 0), movingS: Math.round(item.movingDuration || item.duration || 0),
    km: item.distance ? Math.round(item.distance / 10) / 100 : null,
    elevGain: item.elevationGain != null ? Math.round(item.elevationGain) : null,
    avgHr: item.averageHR ? Math.round(item.averageHR) : null, maxHr: item.maxHR ? Math.round(item.maxHR) : null,
    avgPower: item.avgPower ? Math.round(item.avgPower) : null, np: item.normPower ? Math.round(item.normPower) : null,
    kind: /race/i.test(item.activityName || "") || item.eventType?.typeKey === "race" ? "race" : null,
  };
  if (client && ["run", "ride", "walk", "swim"].includes(sport)) {
    try {
      const sum = summarize(parseAny(await client.downloadFit(item.activityId), "a.zip"));
      for (const k of ["hrHist", "pHist", "profile", "best"]) a[k] = sum[k];
      if (!a.np && sum.np) a.np = sum.np;
    } catch (e) { a.fitError = String(e.message || e).slice(0, 200); }
  }
  return a;
}

export function weightsFrom(json) {
  const out = [];
  const push = (date, grams) => { if (date && grams) out.push({ date: String(date).slice(0, 10), kg: Math.round(grams / 100) / 10 }); };
  for (const d of json?.dailyWeightSummaries || []) push(d.summaryDate, d.latestWeight?.weight ?? d.weight);
  for (const d of json?.dateWeightList || []) push(d.calendarDate || (d.date && new Date(d.date).toISOString()), d.weight);
  if (Array.isArray(json)) for (const d of json) push(d.calendarDate || d.summaryDate, d.weight);
  return out;
}

// Pull everything new since the last sync: newest first, stopping at an activity we already have
// or at the backfill limit (default eight weeks).
export async function syncPerson({ client, known, since, onActivity, onWeight, today }) {
  let start = 0, added = 0, done = false;
  while (!done && start < 1000) {
    const page = await client.listActivities(start, 50);
    if (!Array.isArray(page) || !page.length) break;
    for (const item of page) {
      const date = String(item.startTimeLocal || "").slice(0, 10);
      if (known.has(`g${item.activityId}`)) { done = true; break; }
      if (date && date < since) { done = true; break; }
      await onActivity(await toActivity(item, client));
      added++;
    }
    start += page.length;
    if (page.length < 50) break;
  }
  let weights = 0;
  if (onWeight) {
    try { for (const w of weightsFrom(await client.weights(since, today))) { await onWeight(w); weights++; } }
    catch (e) { if (!(e instanceof GarminError) || e.status !== 404) throw e; }
  }
  return { added, weights };
}
