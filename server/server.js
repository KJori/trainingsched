// trainingsched: a self-hosted training log and planner with Garmin sync and a Claude coach.
// No dependencies beyond Node. It has no login of its own: put it behind an authenticating proxy (e.g. Pangolin).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { openStore, validName } from "./store.js";
import { openSecrets } from "./secrets.js";
import { garminClient, syncPerson, GarminError, GARMIN_BASE } from "./garmin.js";
import { parseAny, summarize } from "./files.js";
import { profilesIn, convert } from "./importer.js";
import { coachTurn } from "./coach.js";
import { listModels, converse, PROVIDERS } from "./llm.js";
import { enrich, todayLocal, addDays, SPORTS } from "../shared/plan.js";
import { haClient, weightEntities, weightHistory } from "./ha.js";
import { newToken, hashToken, pairingLink, tooManyFailures, noteFailure, phonePlan, savePhoto, photoFile, isJpeg, PHOTO_ID, MAX_PHOTO } from "./phone.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = parseInt(process.env.PORT || "8080", 10);
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const SYNC_MIN = Math.max(5, parseInt(process.env.GARMIN_SYNC_MINUTES || "30", 10));
const BACKFILL_DAYS = Math.max(7, parseInt(process.env.GARMIN_BACKFILL_DAYS || "56", 10));

try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.accessSync(DATA_DIR, fs.constants.W_OK); }
catch (e) {
  console.error(`Can't write to the data folder ${DATA_DIR} (${e.code || e.message}). If it's a host folder mounted into the container: chown -R 1000:1000 <folder>`);
  process.exit(1);
}
const store = openStore(path.join(DATA_DIR, "store.json"));
// As a Home Assistant app the Supervisor gives us a token; then only Home Assistant's ingress gateway may connect.
const ADDON = !!process.env.SUPERVISOR_TOKEN;
const GATEWAY = process.env.INGRESS_GATEWAY || "172.30.32.2";
const SUPERVISOR_CORE = process.env.SUPERVISOR_CORE_URL || "http://supervisor/core";
const secrets = openSecrets(path.join(DATA_DIR, "secrets.json"));

// ---------- data helpers ----------
const COLLS = ["activities", "checkins", "events", "adjustments", "weights", "coach", "photos"];
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const phoneUrls = () => ((store.snapshot().settings || {}).phone || {}).urls || [];
const all = (pid, c) => Object.entries(store.snapshot()[`people/${pid}/${c}`] || {}).map(([id, d]) => ({ ...d, id }));
const person = (pid) => { const p = (store.snapshot().people || {})[pid]; return p ? { ...p, id: pid } : null; };
const today = () => todayLocal();
function dataFor(pid) {
  const p = person(pid);
  return {
    person: p,
    activities: enrich(p, all(pid, "activities")),
    checkins: all(pid, "checkins"), events: all(pid, "events"), adjustments: all(pid, "adjustments"), weights: all(pid, "weights"),
  };
}
const newId = (prefix) => `${prefix}${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;

// ---------- validation ----------
const num = (v, lo, hi) => (v === null || v === "" || v === undefined ? null : Number.isFinite(+v) && +v >= lo && +v <= hi ? +v : undefined);
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : undefined);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
class Bad extends Error { constructor(m) { super(m); this.status = 400; } }
function cleanPerson(patch, prev = {}) {
  const p = { ...prev };
  if (patch.name !== undefined) { const n = str(patch.name, 40)?.trim(); if (!n) throw new Bad("Give the profile a name"); p.name = n; }
  if (patch.pronoun !== undefined) { if (!["he", "she", "they"].includes(patch.pronoun)) throw new Bad("Pronoun is he, she or they"); p.pronoun = patch.pronoun; }
  if (patch.about !== undefined) p.about = str(patch.about, 3000) ?? "";
  for (const [k, lo, hi] of [["hrMax", 120, 230], ["hrRest", 30, 100], ["easyHr", 90, 200], ["ftp", 50, 600]]) {
    if (patch[k] !== undefined) { const v = num(patch[k], lo, hi); if (v === undefined) throw new Bad(`${k} should be between ${lo} and ${hi}`); p[k] = v; }
  }
  if (patch.planStart !== undefined) { if (patch.planStart && !DATE.test(patch.planStart)) throw new Bad("Start date as YYYY-MM-DD"); p.planStart = patch.planStart || null; }
  if (patch.restDays !== undefined) {
    const r = [...new Set((patch.restDays || []).map(Number).filter((d) => d >= 0 && d <= 6))];
    if (!r.length) throw new Bad("Keep at least one full rest day a week");
    p.restDays = r;
  }
  if (patch.hard !== undefined) {
    const h = patch.hard;
    p.hard = h && h.sport ? { sport: ["run", "ride"].includes(h.sport) ? h.sport : (() => { throw new Bad("Hard sessions are for running or riding"); })(), day: Math.max(0, Math.min(6, +h.day || 0)), type: str(h.type, 20) || null } : null;
  }
  if (patch.sports !== undefined) {
    const out = {};
    for (const [s, c] of Object.entries(patch.sports || {})) {
      if (!["run", "ride", "climb"].includes(s) || !c) continue;
      const days = [...new Set((c.days || []).map(Number).filter((d) => d >= 0 && d <= 6))].sort();
      out[s] = { on: c.on !== false, days };
      if (s === "climb") { out[s].sessions = num(c.sessions, 0, 7) ?? 2; out[s].sessionMin = num(c.sessionMin, 15, 300) ?? 75; continue; }
      out[s].longDay = num(c.longDay, 0, 6);
      out[s].startMin = num(c.startMin, 0, 2000) ?? 60;
      out[s].capMin = num(c.capMin, 0, 3000) ?? out[s].startMin * 3;
      if (out[s].capMin < out[s].startMin) throw new Bad(`${SPORTS[s].label}: the ceiling is below the starting point`);
    }
    p.sports = out;
  }
  if (patch.parts !== undefined) {
    const x = patch.parts || {};
    p.parts = { training: x.training !== false, weight: !!x.weight, food: !!x.food };
  }
  if (patch.haUser !== undefined) p.haUser = typeof patch.haUser === "string" && patch.haUser.length <= 100 ? patch.haUser : null;
  if (patch.weight !== undefined) {
    const w = patch.weight || {};
    const source = ["garmin", "ha", "manual"].includes(w.source) ? w.source : "manual";
    if (source === "ha" && !/^sensor\.[a-z0-9_]{1,200}$/.test(w.entity || "")) throw new Bad("Choose a Home Assistant weight sensor");
    p.weight = { source, entity: source === "ha" ? w.entity : null };
  }
  if (patch.areas !== undefined) {
    p.areas = (patch.areas || []).slice(0, 12).map((a) => ({
      id: validName(a.id) ? a.id : newId("a"), label: (str(a.label, 40) || "").trim() || "Sore spot",
      sports: (a.sports || []).filter((s) => ["run", "ride", "climb"].includes(s)), since: DATE.test(a.since || "") ? a.since : null, note: str(a.note, 500) || "",
    }));
  }
  return p;
}
function cleanDoc(coll, d, pid) {
  const P = person(pid);
  const areaIds = new Set((P.areas || []).map((a) => a.id));
  if (!d || typeof d !== "object") throw new Bad("Send an object");
  if (coll === "checkins") {
    if (!DATE.test(d.date || "")) throw new Bad("Check-in needs a date");
    const pain = {};
    for (const [k, v] of Object.entries(d.pain || {})) if (areaIds.has(k)) { const n = num(v, 0, 10); if (n != null) pain[k] = Math.round(n); }
    return { date: d.date, kind: d.kind === "morning" ? "morning" : "session", activityId: validName(d.activityId) ? d.activityId : null, rpe: num(d.rpe, 1, 10) ?? null, pain, flags: (d.flags || []).filter((f) => ["swelling", "locking", "givingway", "night", "limp"].includes(f)), flagArea: areaIds.has(d.flagArea) ? d.flagArea : null, note: str(d.note, 2000) || "", at: Date.now() };
  }
  if (coll === "events") {
    if (!DATE.test(d.date || "")) throw new Bad("Event needs a date");
    return { name: (str(d.name, 80) || "Event").trim(), date: d.date, sport: d.sport === "ride" ? "ride" : "run", km: num(d.km, 1, 1000) ?? null };
  }
  if (coll === "adjustments") {
    if (!["proposed", "accepted", "rejected"].includes(d.status)) throw new Bad("Unknown status");
    return { ...d, status: d.status, factor: Math.min(1, Math.max(0, +d.factor || 0)) };
  }
  if (coll === "activities") {
    if (!DATE.test(d.date || "")) throw new Bad("Activity needs a date");
    return { ...d, sport: SPORTS[d.sport] ? d.sport : "other", durationS: num(d.durationS, 0, 172800) ?? 0, movingS: num(d.movingS ?? d.durationS, 0, 172800) ?? 0, kind: d.kind === "race" ? "race" : null };
  }
  if (coll === "weights") {
    if (!DATE.test(d.date || "")) throw new Bad("Weight needs a date");
    const kg = num(d.kg, 20, 400);
    if (kg == null) throw new Bad("Weight should be between 20 and 400 kg");
    return { date: d.date, kg: Math.round(kg * 10) / 10, source: "manual" };
  }
  throw new Bad("Unknown collection");
}

// ---------- Garmin ----------
const syncing = new Map();
async function syncGarmin(pid) {
  if (syncing.has(pid)) return syncing.get(pid);
  const job = (async () => {
    const key = secrets.garminKey(pid);
    if (!key) throw new Bad("Add your Garmin API key first");
    const p = person(pid);
    const client = garminClient(key, GARMIN_BASE);
    const known = new Map(all(pid, "activities").map((a) => [a.id, a]));
    const since = p.garmin?.lastSync ? addDays(p.garmin.lastSync.slice(0, 10), -3) : addDays(today(), -BACKFILL_DAYS);
    try {
      const r = await syncPerson({
        client, since, today: today(),
        known: new Set([...known].filter(([, a]) => a.source !== "import").map(([id]) => id)),
        onActivity: (a) => {
          const prev = known.get(a.id);
          if (prev) { a.kind = prev.kind || a.kind; a.label = prev.label || null; a.grade = prev.grade || null; }
          store.set(`people/${pid}/activities`, a.id, { ...a, id: undefined });
        },
        onWeight: (w) => store.set(`people/${pid}/weights`, `g-${w.date}`, { ...w, source: "garmin" }),
      });
      store.update("people", pid, { garmin: { lastSync: new Date().toISOString(), error: null, added: r.added } });
      return r;
    } catch (e) {
      store.update("people", pid, { garmin: { ...(p.garmin || {}), error: String(e.message || e).slice(0, 300), errorAt: new Date().toISOString() } });
      throw e;
    }
  })().finally(() => syncing.delete(pid));
  syncing.set(pid, job);
  return job;
}
// ---------- Home Assistant ----------
function ha() {
  if (ADDON) return haClient({ base: SUPERVISOR_CORE, token: process.env.SUPERVISOR_TOKEN });
  const c = secrets.ha();
  return c.url && c.token ? haClient({ base: c.url, token: c.token }) : null;
}
async function syncHaWeight(pid) {
  const p = person(pid);
  if (!p?.parts?.weight || p.weight?.source !== "ha" || !p.weight.entity) return { added: 0 };
  const client = ha();
  if (!client) throw new Bad(ADDON ? "Home Assistant isn't reachable" : "Connect Home Assistant under Settings first");
  const have = all(pid, "weights").filter((w) => w.source === "ha").map((w) => w.date).sort();
  const since = have.length ? addDays(have[have.length - 1], -3) : addDays(today(), -BACKFILL_DAYS);
  try {
    const days = await weightHistory(client, p.weight.entity, since);
    for (const w of days) store.set(`people/${pid}/weights`, `ha-${w.date}`, { ...w, source: "ha" });
    store.update("people", pid, { weightSync: { at: new Date().toISOString(), error: null } });
    return { added: days.length };
  } catch (e) {
    store.update("people", pid, { weightSync: { at: new Date().toISOString(), error: String(e.message).slice(0, 300) } });
    throw e;
  }
}
function syncAll() {
  for (const pid of Object.keys(store.snapshot().people || {})) syncHaWeight(pid).catch((e) => console.warn(`Weight from Home Assistant for ${pid}: ${e.message}`));
  for (const pid of Object.keys(store.snapshot().people || {})) if (secrets.garminKey(pid)) syncGarmin(pid).catch((e) => console.warn(`Garmin sync for ${pid}: ${e.message}`));
}

// ---------- http ----------
function send(res, status, body, type) {
  const isRaw = typeof body === "string" || Buffer.isBuffer(body);
  res.writeHead(status, { "content-type": type || (isRaw ? "text/plain; charset=utf-8" : "application/json; charset=utf-8"), "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
  res.end(isRaw ? body : JSON.stringify(body));
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error("Too large"), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
const readJson = async (req, limit = 1e6) => { const b = await readBody(req, limit); if (!b.length) return {}; try { return JSON.parse(b.toString("utf8")); } catch { throw new Bad("That isn't valid JSON"); } };

const STATIC = {
  "/": ["app/index.html", "text/html; charset=utf-8"],
  "/app.js": ["app/app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["app/style.css", "text/css; charset=utf-8"],
  "/sw.js": ["app/sw.js", "text/javascript; charset=utf-8"],
  "/manifest.webmanifest": ["app/manifest.webmanifest", "application/manifest+json"],
  "/icon.svg": ["app/icon.svg", "image/svg+xml"],
  "/shared/plan.js": ["shared/plan.js", "text/javascript; charset=utf-8"],
  "/vendor/qrcode.js": ["app/vendor/qrcode.js", "text/javascript; charset=utf-8"],
};
const sse = new Set();
store.subscribe((rev) => { for (const res of sse) res.write(`data: ${rev}\n\n`); });

const addr = (req) => String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
// Ingress tells us who is logged in to Home Assistant; trusted only when the request came through the gateway.
const haUserOf = (req) => (ADDON && addr(req) === GATEWAY && req.headers["x-remote-user-id"]
  ? { id: String(req.headers["x-remote-user-id"]).slice(0, 100), name: String(req.headers["x-remote-user-display-name"] || req.headers["x-remote-user-name"] || "").slice(0, 100) }
  : null);

async function route(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname, m = req.method;
  // As a Home Assistant app, the phone's port answers only the phone API; the rest only through ingress.
  if (ADDON && addr(req) !== GATEWAY && !p.startsWith("/api/phone/") && !(p === "/healthz" && (addr(req) === "127.0.0.1" || addr(req) === "::1"))) return send(res, 403, { message: "Open this through Home Assistant" });
  if (p.startsWith("/api/phone/")) return phoneRoute(req, res, p, m);
  // Changes must come from this app's own page (a cross-site form or script can't set this header without a preflight we never grant).
  if (m !== "GET" && m !== "HEAD" && req.headers["x-ts"] !== "1" && req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") return send(res, 403, { message: "Not from this app" });
  if (m === "GET" && STATIC[p]) return send(res, 200, fs.readFileSync(path.join(ROOT, STATIC[p][0])), STATIC[p][1]);
  if (p === "/healthz") return send(res, 200, "ok");
  if (p === "/api/live") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write(`data: ${store.rev}\n\n`); sse.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => { clearInterval(ping); sse.delete(res); });
    return;
  }
  if (p === "/api/state" && m === "GET") {
    const people = Object.entries(store.snapshot().people || {}).map(([id, d]) => ({ id, name: d.name, garmin: { ...(d.garmin || {}), ...secrets.view(id).garmin } }));
    return send(res, 200, { people, coach: secrets.view().coach, today: today(), me: haUserOf(req), ha: { addon: ADDON, ready: !!ha(), ...(ADDON ? {} : secrets.view().ha) } });
  }
  if (p === "/api/ha/settings" && m === "PUT") {
    if (ADDON) throw new Bad("As a Home Assistant app it connects by itself");
    const b = await readJson(req);
    if (b.url && !/^https?:\/\/[^\s/]+/i.test(b.url)) throw new Bad("The address should start with http:// or https://");
    if (b.url && b.token) { try { await haClient({ base: b.url, token: b.token }).get("/api/"); } catch (e) { return send(res, 400, { message: e.message }); } }
    secrets.setHa(b.url, b.token);
    return send(res, 200, secrets.view().ha);
  }
  if (p === "/api/ha/weight-entities" && m === "GET") {
    const client = ha();
    if (!client) throw new Bad("Connect Home Assistant under Settings first");
    try { return send(res, 200, { entities: weightEntities(await client.states()) }); }
    catch (e) { return send(res, e.status || 502, { message: e.message }); }
  }
  if (p === "/api/coach/settings" && m === "PUT") {
    secrets.setCoach(await readJson(req));
    return send(res, 200, secrets.view().coach);
  }
  if (p === "/api/coach/models" && m === "POST") {
    try { return send(res, 200, { models: await listModels(secrets.coach(await readJson(req))) }); }
    catch (e) { return send(res, e.status || 502, { message: e.message }); }
  }
  if (p === "/api/coach/test" && m === "POST") {
    const cfg = secrets.coach(await readJson(req));
    let called = false;
    try {
      const t0 = Date.now();
      const out = await converse(cfg, {
        system: "You are testing a connection. Call the ping tool once with ok set to true, then reply with the single word: ready.",
        messages: [{ role: "user", content: "Test." }],
        tools: [{ name: "ping", description: "Confirms that tool calls work.", parameters: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } }],
        onTool: async () => { called = true; return "pong"; },
      });
      return send(res, 200, { ok: true, tools: called, noTools: !!out.noTools, seconds: Math.round((Date.now() - t0) / 100) / 10, reply: out.text.slice(0, 200) });
    } catch (e) { return send(res, e.status && e.status < 500 ? e.status : 502, { message: e.message }); }
  }
  if (p === "/api/people" && m === "POST") {
    const b = await readJson(req);
    const id = newId("p");
    const prof = cleanPerson({ restDays: [3], sports: {}, areas: [], ...b, name: b.name });
    store.set("people", id, prof);
    return send(res, 201, { id, ...prof });
  }
  if (p === "/api/phone-settings" && m === "PUT") {
    const b = await readJson(req);
    const urls = (Array.isArray(b.urls) ? b.urls : []).map((u) => String(u).trim().replace(/\/+$/, "")).filter(Boolean).slice(0, 5);
    for (const u of urls) if (!/^https?:\/\/[^\s/]+(:\d+)?$/i.test(u)) throw new Bad(`"${u}" should look like http://192.168.1.10:8095 (no path)`);
    store.set("settings", "phone", { urls });
    return send(res, 200, { urls });
  }
  if (p === "/api/export" && m === "GET") {
    return send(res, 200, { format: "trainingsched", version: 2, exportedAt: new Date().toISOString(), collections: store.snapshot() });
  }
  const pm = p.match(/^\/api\/people\/([A-Za-z0-9_-]{1,100})(?:\/(.*))?$/);
  if (!pm) return send(res, 404, { message: "Not found" });
  const pid = pm[1], rest = pm[2] || "";
  const P = person(pid);
  if (!P) return send(res, 404, { message: "No such profile" });

  if (!rest) {
    if (m === "GET") return send(res, 200, { ...dataFor(pid), photos: all(pid, "photos"), devices: devicesOf(pid), phoneUrls: phoneUrls(), coach: Object.fromEntries(all(pid, "coach").map((d) => [d.id, d])), garmin: { ...(P.garmin || {}), ...secrets.view(pid).garmin } });
    if (m === "PUT") { const next = cleanPerson(await readJson(req), P); delete next.id; store.set("people", pid, next); return send(res, 200, next); }
    if (m === "DELETE") {
      for (const c of COLLS) for (const d of all(pid, c)) store.remove(`people/${pid}/${c}`, d.id);
      for (const d of devicesOf(pid)) { store.remove("devices", d.id); secrets.removeDevice(d.id); }
      fs.rmSync(path.join(DATA_DIR, "photos", pid), { recursive: true, force: true });
      store.remove("people", pid); secrets.setGarmin(pid, ""); return send(res, 200, { ok: true });
    }
  }
  if (rest === "garmin/key" && m === "PUT") {
    const b = await readJson(req);
    if (b.key) { // check it before keeping it
      try { await garminClient(b.key.trim(), GARMIN_BASE).getToken(); }
      catch (e) { return send(res, 400, { message: e.message }); }
    }
    secrets.setGarmin(pid, b.key || "");
    if (b.key) syncGarmin(pid).catch((e) => console.warn(`Garmin sync for ${pid}: ${e.message}`));
    return send(res, 200, secrets.view(pid).garmin);
  }
  if (rest === "garmin/sync" && m === "POST") {
    try { return send(res, 200, await syncGarmin(pid)); }
    catch (e) { return send(res, e.status === 400 ? 400 : 502, { message: e.message }); }
  }
  if (rest === "devices" && m === "POST") {
    const b = await readJson(req);
    const urls = phoneUrls();
    if (!urls.length) throw new Bad("Fill in the address the phone should use first");
    const id = newId("d"), token = newToken();
    store.set("devices", id, { pid, name: (str(b.name, 40) || "Phone").trim() || "Phone", createdAt: new Date().toISOString(), lastSeen: null });
    secrets.addDevice(id, pid, hashToken(token));
    return send(res, 201, { id, link: pairingLink({ name: P.name, urls, token }) });
  }
  const devm = rest.match(/^devices\/([A-Za-z0-9_-]{1,100})$/);
  if (devm && m === "DELETE") {
    const d = (store.snapshot().devices || {})[devm[1]];
    if (!d || d.pid !== pid) return send(res, 404, { message: "No such phone" });
    store.remove("devices", devm[1]); secrets.removeDevice(devm[1]);
    return send(res, 200, { ok: true });
  }
  const phm = rest.match(/^photos\/([A-Za-z0-9-]{8,64})(\.jpg)?$/);
  if (phm) {
    const doc = (store.snapshot()[`people/${pid}/photos`] || {})[phm[1]];
    if (!doc) return send(res, 404, { message: "No such photo" });
    if (m === "GET" && phm[2]) {
      res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
      return fs.createReadStream(photoFile(DATA_DIR, pid, phm[1])).on("error", () => res.end()).pipe(res);
    }
    if (m === "DELETE") { fs.rmSync(photoFile(DATA_DIR, pid, phm[1]), { force: true }); store.remove(`people/${pid}/photos`, phm[1]); return send(res, 200, { ok: true }); }
  }
  if (rest === "weight/sync" && m === "POST") {
    try { return send(res, 200, await syncHaWeight(pid)); }
    catch (e) { return send(res, e.status && e.status < 500 ? e.status : 502, { message: e.message }); }
  }
  if (rest === "upload" && m === "POST") {
    const buf = await readBody(req, 30e6);
    const name = url.searchParams.get("name") || "";
    let parsed;
    try { parsed = parseAny(buf, name); } catch (e) { throw new Bad(e.message); }
    const sum = summarize(parsed);
    const start = new Date(parsed.startUnix * 1000);
    const local = new Date(start.getTime() - start.getTimezoneOffset() * 60000).toISOString();
    const sport = SPORTS[url.searchParams.get("sport")] ? url.searchParams.get("sport") : parsed.sport || "other";
    const id = `f${crypto.createHash("sha1").update(buf).digest("hex").slice(0, 16)}`;
    const a = { source: "file", name: name.replace(/\.[^.]+$/, "").slice(0, 80), date: local.slice(0, 10), start: local.slice(11, 16), sport, indoor: parsed.indoor, kind: null, ...sum };
    store.set(`people/${pid}/activities`, id, a);
    return send(res, 201, { id, ...a });
  }
  if (rest === "import" && m === "POST") {
    const b = await readJson(req, 50e6);
    const profiles = profilesIn(b.export);
    if (!profiles.length) throw new Bad("No sessions found in that file");
    if (!b.profile && profiles.length > 1) return send(res, 200, { choose: profiles });
    const r = convert(b.export, b.profile || profiles[0].id, today());
    const have = new Set(all(pid, "activities").map((a) => a.id));
    let added = 0;
    for (const a of r.activities) if (!have.has(a.id)) { const { id, ...d } = a; store.set(`people/${pid}/activities`, id, d); added++; }
    for (const c of r.checkins) { const { id, ...d } = c; store.set(`people/${pid}/checkins`, id, d); }
    for (const e of r.events) { const { id, ...d } = e; store.set(`people/${pid}/events`, id, d); }
    const fill = Object.fromEntries(Object.entries(r.person).filter(([k]) => P[k] == null || P[k] === ""));
    if (Object.keys(fill).length) store.update("people", pid, fill);
    return send(res, 200, { added, checkins: r.checkins.length, events: r.events.length, filled: Object.keys(fill) });
  }
  if ((rest === "coach/chat" || rest === "coach/review") && m === "POST") {
    const b = await readJson(req);
    const chat = all(pid, "coach").find((d) => d.id === "chat") || { turns: [] };
    const review = rest === "coach/review";
    if (!review && !(typeof b.message === "string" && b.message.trim())) throw new Bad("Type a message");
    const history = review ? [] : chat.turns.slice(-16).map((t) => ({ role: t.role, content: t.content }));
    const messages = review ? [{ role: "user", content: "Write this week's review." }] : [...history, { role: "user", content: b.message.trim().slice(0, 4000) }];
    try {
      const out = await coachTurn({
        cfg: secrets.coach(), person: P, data: dataFor(pid), messages, mode: review ? "review" : "chat", today: today(),
        onPropose: (prop) => { const id = newId("adj"); const d = { ...prop, status: "proposed", at: Date.now() }; store.set(`people/${pid}/adjustments`, id, d); return { id, ...d }; },
      });
      if (review) store.set(`people/${pid}/coach`, "review", { text: out.text, at: Date.now(), week: today() });
      else store.set(`people/${pid}/coach`, "chat", { turns: [...chat.turns, { role: "user", content: b.message.trim(), at: Date.now() }, { role: "assistant", content: out.text, at: Date.now() }].slice(-60) });
      return send(res, 200, out);
    } catch (e) { return send(res, e.status || 502, { message: e.message }); }
  }
  if (rest === "coach/chat" && m === "DELETE") { store.remove(`people/${pid}/coach`, "chat"); return send(res, 200, { ok: true }); }

  const dm = rest.match(/^(activities|checkins|events|adjustments|weights)\/([A-Za-z0-9_-]{1,100})$/);
  if (dm) {
    const [, coll, id] = dm;
    if (m === "PUT") {
      const b = await readJson(req);
      const prev = (store.snapshot()[`people/${pid}/${coll}`] || {})[id];
      const doc = cleanDoc(coll, coll === "activities" && prev ? { ...prev, ...b } : b, pid);
      store.set(`people/${pid}/${coll}`, id, doc);
      return send(res, 200, { id, ...doc });
    }
    if (m === "DELETE") { store.remove(`people/${pid}/${coll}`, id); return send(res, 200, { ok: true }); }
  }
  return send(res, 404, { message: "Not found" });
}

// ---------- the phone app (docs/PHONE-API.md) ----------
function devicesOf(pid) { return Object.entries(store.snapshot().devices || {}).filter(([, d]) => d.pid === pid).map(([id, d]) => ({ ...d, id })); }
async function phoneRoute(req, res, p, m) {
  const ip = addr(req);
  if (tooManyFailures(ip)) return send(res, 429, { message: "Too many wrong tokens; wait a minute" });
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const dev = token ? secrets.deviceByHash(hashToken(token)) : null;
  const meta = dev && (store.snapshot().devices || {})[dev.id];
  const P = dev && person(dev.pid);
  if (!dev || !meta || !P) { noteFailure(ip); return send(res, 401, { message: "This phone isn't paired (any more): pair it again from Settings → Phone app" }); }
  const last = meta.lastSeen ? Date.parse(meta.lastSeen) : 0;
  if (Date.now() - last > 60000) store.update("devices", dev.id, { lastSeen: new Date().toISOString() });
  const pid = dev.pid;
  if (p === "/api/phone/v1/hello" && m === "GET") return send(res, 200, { person: P.name, version: VERSION });
  if (p === "/api/phone/v1/plan" && m === "GET") {
    return send(res, 200, { person: P.name, generatedAt: new Date().toISOString(), ...phonePlan(P, dataFor(pid), today()) });
  }
  if (p === "/api/phone/v1/photos" && m === "POST") {
    const id = String(req.headers["x-photo-id"] || "");
    if (!PHOTO_ID.test(id)) return send(res, 400, { message: "X-Photo-Id should be 8 to 64 letters, digits or dashes" });
    const takenAt = String(req.headers["x-taken-at"] || "");
    if (!Number.isFinite(Date.parse(takenAt))) return send(res, 400, { message: "X-Taken-At should be a date and time (ISO 8601)" });
    const coll = `people/${pid}/photos`;
    if ((store.snapshot()[coll] || {})[id]) { req.resume(); return send(res, 200, { id, new: false }); }
    const buf = await readBody(req, MAX_PHOTO);
    if (!isJpeg(buf)) return send(res, 400, { message: "Send the photo as a JPEG" });
    savePhoto(DATA_DIR, pid, id, buf);
    // The day and time as the phone saw them (its own time zone), not converted to the server's.
    const local = takenAt.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
    if (!local) return send(res, 400, { message: "X-Taken-At should look like 2027-01-05T12:31:00+01:00" });
    store.set(coll, id, { kind: "meal", takenAt: new Date(takenAt).toISOString(), date: local[1], time: local[2], receivedAt: new Date().toISOString(), bytes: buf.length, device: dev.id, status: "new" });
    return send(res, 201, { id, new: true });
  }
  return send(res, 404, { message: "Not found" });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => {
    if (e.status && e.status < 500) return send(res, e.status, { message: e.message });
    console.error(e); send(res, 500, { message: "Something went wrong on the server" });
  });
});
server.listen(PORT, () => {
  console.log(`trainingsched on :${PORT}, data in ${DATA_DIR}`);
  setTimeout(syncAll, 10000).unref();
  setInterval(syncAll, SYNC_MIN * 60000).unref();
});
