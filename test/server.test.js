// End-to-end: the real server against fake Garmin and Anthropic servers. All data here is made up.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { makeFit, zipOne } from "./fitgen.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const listen = (srv) => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const daysAgo = (n) => { const d = new Date(Date.now() - n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// ---- fake Garmin ----
const garminLog = [];
const fakeActs = [
  { activityId: 9000000002, activityName: "Evening Run", startTimeLocal: `${daysAgo(1)} 18:00:00`, activityType: { typeKey: "running" }, distance: 5040, duration: 1800, movingDuration: 1800, elapsedDuration: 1850, averageHR: 131, maxHR: 150 },
  { activityId: 9000000001, activityName: "Indoor Cycling", startTimeLocal: `${daysAgo(3)} 19:00:00`, activityType: { typeKey: "indoor_cycling" }, distance: 0, duration: 3600, movingDuration: 3600, averageHR: 128, avgPower: 190 },
];
const garmin = http.createServer((req, res) => {
  garminLog.push(`${req.method} ${req.url} ${req.headers.authorization || ""}`);
  if (req.url.startsWith("/personalapitoken-service")) {
    if (req.headers.authorization !== "ApiKey good-key") { res.writeHead(401); return res.end("no"); }
    res.writeHead(200, { "content-type": "text/plain" }); return res.end("tok-123");
  }
  if (req.headers.authorization !== "Bearer tok-123") { res.writeHead(401); return res.end(); }
  if (req.url.startsWith("/activitylist-service")) {
    const start = +new URL(req.url, "http://x").searchParams.get("start");
    res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(start ? [] : fakeActs));
  }
  if (req.url.startsWith("/download-service/files/activity/9000000002")) { res.writeHead(200); return res.end(zipOne("9000000002_ACTIVITY.fit", makeFit({ seconds: 1800, sport: 1, speed: 2.8 }))); }
  if (req.url.startsWith("/download-service/files/activity/")) { res.writeHead(200); return res.end(zipOne("a.fit", makeFit({ seconds: 3600, sport: 2, speed: 8, power: () => 190 }))); }
  if (req.url.startsWith("/weight-service")) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ dateWeightList: [{ calendarDate: daysAgo(2), weight: 70500 }] })); }
  res.writeHead(404); res.end();
});

// ---- fake Anthropic: first tries to add load, then eases, then answers ----
const claudeLog = [];
let claudeStep = 0;
const claude = http.createServer(async (req, res) => {
  let body = ""; for await (const c of req) body += c;
  const j = JSON.parse(body);
  claudeLog.push({ key: req.headers["x-api-key"], body: j });
  res.writeHead(200, { "content-type": "application/json" });
  const monday = (() => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
  claudeStep++;
  if (claudeStep === 1) return res.end(JSON.stringify({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "propose_change", input: { week: monday, factor: 1.4, note: "more!" } }] }));
  if (claudeStep === 2) return res.end(JSON.stringify({ stop_reason: "tool_use", content: [{ type: "text", text: "Easing." }, { type: "tool_use", id: "t2", name: "propose_change", input: { week: monday, sport: "run", factor: 0.8, note: "Hip was 3/10." } }] }));
  return res.end(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "Hold the week. No extra run." }] }));
});

// ---- fake Ollama ----
const ollama = http.createServer(async (req, res) => {
  let b = ""; for await (const c of req) b += c;
  res.writeHead(200, { "content-type": "application/json" });
  if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "qwen3:8b" }] }));
  const j = JSON.parse(b);
  const last = j.messages.at(-1);
  if (last.role === "tool") return res.end(JSON.stringify({ message: { role: "assistant", content: "ready" } }));
  res.end(JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "ping", arguments: { ok: true } } }] } }));
});

let srv, base, dataDir;
test.before(async () => {
  const gp = await listen(garmin), cp = await listen(claude), op = await listen(ollama);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-test-"));
  const port = 20000 + Math.floor(Math.random() * 20000);
  srv = spawn(process.execPath, [path.join(ROOT, "server/server.js")], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, GARMIN_BASE_URL: `http://127.0.0.1:${gp}`, ANTHROPIC_BASE_URL: `http://127.0.0.1:${cp}`, OLLAMA_BASE_URL: `http://127.0.0.1:${op}`, ANTHROPIC_API_KEY: "", MISTRAL_API_KEY: "", COACH_PROVIDER: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  srv.stderr.on("data", (d) => process.stderr.write(d));
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${base}/healthz`)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("server didn't start");
});
test.after(() => { srv.kill(); garmin.close(); claude.close(); ollama.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const call = async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};

let pid;
test("serves the page and the shared planner", async () => {
  const html = await (await fetch(base + "/")).text();
  assert.match(html, /<title>Training<\/title>/);
  assert.match(await (await fetch(base + "/shared/plan.js")).text(), /export function makePlanner/);
  assert.equal((await fetch(base + "/manifest.webmanifest")).headers.get("content-type"), "application/manifest+json");
});

test("profiles: create and set up; a rest day is required", async () => {
  const r = await call("POST", "/api/people", { name: "Sam", pronoun: "they" });
  assert.equal(r.status, 201); pid = r.body.id;
  const bad = await call("PUT", `/api/people/${pid}`, { restDays: [] });
  assert.equal(bad.status, 400);
  const ok = await call("PUT", `/api/people/${pid}`, {
    hrMax: 190, hrRest: 55, planStart: daysAgo(14), restDays: [3],
    sports: { run: { on: true, days: [1, 3, 5, 6], longDay: 6, startMin: 90, capMin: 240 } },
    areas: [{ label: "Right hip", sports: ["run", "ride"] }],
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.areas[0].label, "Right hip");
  assert.ok(ok.body.areas[0].id);
});

test("Garmin: a wrong key is refused, a good one syncs activities with FIT details and weight", async () => {
  const bad = await call("PUT", `/api/people/${pid}/garmin/key`, { key: "nope" });
  assert.equal(bad.status, 400);
  assert.match(bad.body.message, /didn't accept/);
  const ok = await call("PUT", `/api/people/${pid}/garmin/key`, { key: "good-key" });
  assert.equal(ok.status, 200); assert.equal(ok.body.set, true); assert.equal(ok.body.hint, "…-key");
  const s = await call("POST", `/api/people/${pid}/garmin/sync`);
  assert.equal(s.status, 200);
  const d = (await call("GET", `/api/people/${pid}`)).body;
  const runA = d.activities.find((a) => a.id === "g9000000002");
  assert.ok(runA, JSON.stringify(d.activities.map((a) => a.id)));
  assert.equal(runA.sport, "run"); assert.equal(runA.date, daysAgo(1)); assert.ok(runA.hrHist && runA.profile);
  const ride = d.activities.find((a) => a.id === "g9000000001");
  assert.equal(ride.sport, "ride"); assert.equal(ride.indoor, true); assert.ok(ride.pHist);
  assert.equal(d.weights[0].kg, 70.5);
  assert.equal(d.garmin.set, true); assert.ok(d.garmin.lastSync);
  // the key never reaches the page
  assert.ok(!JSON.stringify(d).includes("good-key"));
  assert.ok(!JSON.stringify((await call("GET", "/api/state")).body).includes("good-key"));
  assert.ok(!(await (await fetch(base + "/api/export")).text()).includes("good-key"));
  // a second sync adds nothing
  assert.equal((await call("POST", `/api/people/${pid}/garmin/sync`)).body.added, 0);
});

test("check-ins only keep pain for the person's own sore spots", async () => {
  const d = (await call("GET", `/api/people/${pid}`)).body;
  const hip = d.person.areas[0].id;
  const r = await call("PUT", `/api/people/${pid}/checkins/c-g9000000002`, { date: daysAgo(1), kind: "session", activityId: "g9000000002", rpe: 4, pain: { [hip]: 3, other: 9 }, flags: ["limp", "bogus"] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.pain, { [hip]: 3 });
  assert.deepEqual(r.body.flags, ["limp"]);
});

test("file upload", async () => {
  const r = await fetch(`${base}/api/people/${pid}/upload?name=morning.fit`, { method: "POST", body: makeFit({ seconds: 1200, sport: 1 }) });
  const j = await r.json();
  assert.equal(r.status, 201, JSON.stringify(j)); assert.equal(j.sport, "run"); assert.equal(j.movingS, 1200);
  const junk = await fetch(`${base}/api/people/${pid}/upload?name=x.txt`, { method: "POST", body: "hello" });
  assert.equal(junk.status, 400);
});

test("coach: needs a key; can't add load; easing shows up as a proposal", async () => {
  const none = await call("POST", `/api/people/${pid}/coach/chat`, { message: "Can I do an extra long run?" });
  assert.equal(none.status, 400);
  await call("PUT", "/api/coach/settings", { provider: "anthropic", key: "sk-test-1234", model: "claude-test" });
  const r = await call("POST", `/api/people/${pid}/coach/chat`, { message: "Can I do an extra long run?" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.text, "Hold the week. No extra run.");
  assert.equal(r.body.proposals.length, 1);
  assert.equal(r.body.proposals[0].factor, 0.8);
  assert.equal(claudeLog[0].key, "sk-test-1234");
  assert.equal(claudeLog[0].body.model, "claude-test");
  assert.match(claudeLog[0].body.system, /You cannot add load/);
  assert.equal(claudeLog[0].body.tools[0].name, "propose_change");
  assert.ok(claudeLog[0].body.tools[0].input_schema);
  assert.match(claudeLog[0].body.system, /Right hip/);
  assert.match(claudeLog[0].body.system, /they\/them/);
  const refused = claudeLog[1].body.messages.at(-1).content[0];
  assert.match(refused.content, /Refused/);
  const d = (await call("GET", `/api/people/${pid}`)).body;
  assert.equal(d.adjustments.length, 1); assert.equal(d.adjustments[0].status, "proposed");
  assert.equal(d.coach.chat.turns.length, 2);
  // accepting can't sneak the factor above 1
  const acc = await call("PUT", `/api/people/${pid}/adjustments/${d.adjustments[0].id}`, { ...d.adjustments[0], status: "accepted", factor: 3 });
  assert.equal(acc.body.factor, 1);
  const st = (await call("GET", "/api/state")).body;
  assert.equal(st.coach.set, true); assert.equal(st.coach.hint, "…1234"); assert.equal(st.coach.ready, true);
  assert.ok(!JSON.stringify(st).includes("sk-test-1234"));
});

test("coach settings: switching provider, Ollama model list and connection test, keys kept per provider", async () => {
  let r = await call("PUT", "/api/coach/settings", { provider: "mistral" });
  assert.equal(r.body.ready, false, "Mistral without a key isn't ready");
  assert.equal(r.body.model, "mistral-medium-latest");
  r = await call("PUT", "/api/coach/settings", { provider: "ollama", model: "qwen3:8b" });
  assert.equal(r.body.ready, true);
  assert.match(r.body.base, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.deepEqual((await call("POST", "/api/coach/models", { provider: "ollama" })).body.models, ["qwen3:8b"]);
  const t = await call("POST", "/api/coach/test", {});
  assert.equal(t.status, 200, JSON.stringify(t.body)); assert.equal(t.body.tools, true);
  const bad = await call("PUT", "/api/coach/settings", { base: "ftp://nope" });
  assert.equal(bad.status, 400);
  // the Claude key saved earlier is still there when switching back
  r = await call("PUT", "/api/coach/settings", { provider: "anthropic" });
  assert.equal(r.body.ready, true); assert.equal(r.body.model, "claude-test");
});

test("imports an old export: sessions, notes, future goals; Garmin ids line up", async () => {
  const exp = {
    format: "trainingsched", version: 1, athlete: "Main",
    collections: {
      sessions: {
        "s1": { date: daysAgo(30), sport: "ride", kind: "endurance", durationS: 3600, km: 30, rpe: 3, notes: "fine", fileName: "activity_8000000001.tcx" },
        "s2": { date: daysAgo(29), sport: "climb", kind: "boulder", durationS: 2700, niggle: "finger a bit" },
      },
      "athletes/other/sessions": { "x": { date: daysAgo(10), sport: "run", durationS: 1500 } },
      athletes: { other: { name: "Other" } },
      goals: { g1: { title: "Spring Trail 13 km", date: daysAgo(-90), sport: "run" }, g0: { title: "Old", date: daysAgo(100) } },
      config: { profile: { about: "Made-up athlete", maxHr: 185, ftp: 250 } },
    },
  };
  const choose = await call("POST", `/api/people/${pid}/import`, { export: exp });
  assert.deepEqual(choose.body.choose.map((c) => c.id), ["main", "other"]);
  const r = await call("POST", `/api/people/${pid}/import`, { export: exp, profile: "main" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.added, 2); assert.equal(r.body.events, 1);
  const d = (await call("GET", `/api/people/${pid}`)).body;
  assert.ok(d.activities.some((a) => a.id === "g8000000001" && a.source === "import"));
  assert.equal(d.events[0].name, "Spring Trail"); assert.equal(d.events[0].km, 13);
  assert.match(d.checkins.find((c) => c.activityId?.startsWith("is2"))?.note || "", /finger/);
  assert.equal(d.person.hrMax, 190, "doesn't overwrite what's already set");
  assert.equal(d.person.ftp, 250, "fills what was empty");
});

test("live updates and deleting a person removes their data and key", async () => {
  const res = await fetch(base + "/api/live");
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  res.body.cancel();
  const del = await call("DELETE", `/api/people/${pid}`);
  assert.equal(del.status, 200);
  assert.equal((await call("GET", `/api/people/${pid}`)).status, 404);
  const secrets = JSON.parse(fs.readFileSync(path.join(dataDir, "secrets.json"), "utf8"));
  assert.ok(!secrets.garmin?.[pid]);
  assert.equal((fs.statSync(path.join(dataDir, "secrets.json")).mode & 0o777), 0o600);
});
