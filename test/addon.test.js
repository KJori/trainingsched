// The server as a Home Assistant app (fake Supervisor), and the add-on files themselves.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const listen = (srv) => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
const iso = (n) => new Date(Date.now() - n * 864e5).toISOString();

// A fake Home Assistant behind the Supervisor proxy (http://supervisor/core/api/...).
const seen = [];
const core = http.createServer((req, res) => {
  seen.push({ url: req.url, auth: req.headers.authorization });
  if (req.headers.authorization !== "Bearer sup-token") { res.writeHead(401); return res.end(); }
  res.writeHead(200, { "content-type": "application/json" });
  if (req.url === "/core/api/states") return res.end(JSON.stringify([
    { entity_id: "sensor.scale_weight", state: "71.3", attributes: { unit_of_measurement: "kg", friendly_name: "Scale weight" } },
    { entity_id: "sensor.outdoor_temperature", state: "4", attributes: { unit_of_measurement: "°C" } },
  ]));
  if (req.url === "/core/api/states/sensor.scale_weight") return res.end(JSON.stringify({ state: "71.3", attributes: { unit_of_measurement: "kg" } }));
  if (req.url.startsWith("/core/api/history/period/")) return res.end(JSON.stringify([[{ state: "71.8", last_changed: iso(3) }, { state: "71.3", last_changed: iso(1) }]]));
  if (req.url === "/core/api/") return res.end(JSON.stringify({ message: "API running." }));
  res.writeHead(404); res.end();
});

function start(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-addon-"));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const proc = spawn(process.execPath, [path.join(ROOT, "server/server.js")], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, ...env }, stdio: ["ignore", "ignore", "pipe"] });
  proc.stderr.on("data", (d) => process.stderr.write(d));
  const base = `http://127.0.0.1:${port}`;
  return {
    base, dir, proc,
    async up() { for (let i = 0; i < 50; i++) { try { if ((await fetch(`${base}/healthz`)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); } throw new Error("no start"); },
    stop() { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

let gw, locked, corePort;
test.before(async () => {
  corePort = await listen(core);
  const env = { SUPERVISOR_TOKEN: "sup-token", SUPERVISOR_CORE_URL: `http://127.0.0.1:${corePort}/core` };
  gw = start({ ...env, INGRESS_GATEWAY: "127.0.0.1" }); // the test plays the ingress gateway
  locked = start({ ...env, INGRESS_GATEWAY: "172.30.32.2" }); // the real gateway address: the test is an outsider
  await gw.up(); await locked.up();
});
test.after(() => { gw.stop(); locked.stop(); core.close(); });

const H = { "x-remote-user-id": "u-123", "x-remote-user-name": "sam", "x-remote-user-display-name": "Sam" };
const call = async (srv, method, p, body, headers = {}) => {
  const r = await fetch(srv.base + p, { method, headers: { ...H, ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test("only the ingress gateway gets in; the health check still works", async () => {
  assert.equal((await call(locked, "GET", "/api/state")).status, 403);
  assert.equal((await call(locked, "GET", "/")).status, 403);
  assert.equal((await fetch(locked.base + "/healthz")).status, 200);
  assert.equal((await call(gw, "GET", "/api/state")).status, 200);
});

test("knows the Home Assistant user, and a profile can be linked to it", async () => {
  const st = (await call(gw, "GET", "/api/state")).body;
  assert.deepEqual(st.me, { id: "u-123", name: "Sam" });
  assert.equal(st.ha.addon, true); assert.equal(st.ha.ready, true);
  const p = (await call(gw, "POST", "/api/people", { name: "Sam", parts: { training: false, weight: true } })).body;
  assert.deepEqual(p.parts, { training: false, weight: true, food: false });
  await call(gw, "PUT", `/api/people/${p.id}`, { haUser: "u-123" });
  const st2 = (await call(gw, "GET", "/api/state")).body;
  assert.equal(st2.people.length, 1);
  assert.equal((await call(gw, "GET", `/api/people/${p.id}`)).body.person.haUser, "u-123");
});

test("weight from a Home Assistant sensor, through the Supervisor", async () => {
  const pid = (await call(gw, "GET", "/api/state")).body.people[0].id;
  const ents = await call(gw, "GET", "/api/ha/weight-entities");
  assert.deepEqual(ents.body.entities.map((e) => e.entity), ["sensor.scale_weight"]);
  assert.equal((await call(gw, "PUT", `/api/people/${pid}`, { weight: { source: "ha", entity: "sensor.bad entity" } })).status, 400);
  await call(gw, "PUT", `/api/people/${pid}`, { weight: { source: "ha", entity: "sensor.scale_weight" } });
  const r = await call(gw, "POST", `/api/people/${pid}/weight/sync`);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.added, 2);
  const d = (await call(gw, "GET", `/api/people/${pid}`)).body;
  assert.deepEqual(d.weights.map((w) => [w.source, w.kg]).sort(), [["ha", 71.3], ["ha", 71.8]]);
  assert.ok(seen.every((s) => s.auth === "Bearer sup-token"));
  // typed in by hand
  const m = await call(gw, "PUT", `/api/people/${pid}/weights/m-2027-01-05`, { date: "2027-01-05", kg: 70.94, source: "ha" });
  assert.deepEqual(m.body, { id: "m-2027-01-05", date: "2027-01-05", kg: 70.9, source: "manual" });
  assert.equal((await call(gw, "PUT", `/api/people/${pid}/weights/m-2027-01-06`, { date: "2027-01-06", kg: 3 })).status, 400);
});

test("as an app, Home Assistant settings can't be changed (it connects by itself)", async () => {
  assert.equal((await call(gw, "PUT", "/api/ha/settings", { url: "http://x", token: "t" })).status, 400);
});

test("changes from another site are refused", async () => {
  const r = await call(gw, "POST", "/api/people", { name: "X" }, { "sec-fetch-site": "cross-site" });
  assert.equal(r.status, 403);
  const ok = await call(gw, "POST", "/api/people", { name: "Y" }, { "sec-fetch-site": "same-origin", "x-ts": "1" });
  assert.equal(ok.status, 201);
});

test("in Docker: Home Assistant by address and token, checked before saving", async () => {
  const srv = start({ SUPERVISOR_TOKEN: "" });
  await srv.up();
  try {
    const st = (await call(srv, "GET", "/api/state")).body;
    assert.equal(st.me, null, "no Home Assistant user outside ingress");
    assert.equal(st.ha.addon, false); assert.equal(st.ha.ready, false);
    const bad = await call(srv, "PUT", "/api/ha/settings", { url: `http://127.0.0.1:${corePort}/core`, token: "wrong" });
    assert.equal(bad.status, 400); assert.match(bad.body.message, /didn't accept/);
    const ok = await call(srv, "PUT", "/api/ha/settings", { url: `http://127.0.0.1:${corePort}/core`, token: "sup-token" });
    assert.equal(ok.status, 200); assert.equal(ok.body.set, true); assert.equal(ok.body.hint, "…oken");
    const st2 = (await call(srv, "GET", "/api/state")).body;
    assert.equal(st2.ha.ready, true);
    assert.ok(!JSON.stringify(st2).includes("sup-token"));
    assert.equal((await call(srv, "GET", "/api/ha/weight-entities")).body.entities.length, 1);
  } finally { srv.stop(); }
});

test("the add-on files agree with each other", () => {
  const cfg = fs.readFileSync(path.join(ROOT, "trainingsched/config.yaml"), "utf8");
  const docker = fs.readFileSync(path.join(ROOT, "trainingsched/Dockerfile"), "utf8");
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const version = cfg.match(/^version: "([^"]+)"/m)[1];
  assert.equal(docker.match(/^FROM ghcr\.io\/kjori\/trainingsched:(\S+)/m)[1], version, "Dockerfile FROM tag = config version");
  assert.equal(pkg.version, version, "package.json version = config version");
  assert.match(cfg, /^ingress_port: 8080$/m);
  assert.match(fs.readFileSync(path.join(ROOT, "Dockerfile"), "utf8"), /PORT=8080/);
  assert.match(docker, /^USER root$/m);
  assert.ok(fs.existsSync(path.join(ROOT, "repository.yaml")));
  for (const f of ["icon.png", "logo.png", "DOCS.md", "README.md", "CHANGELOG.md"]) assert.ok(fs.existsSync(path.join(ROOT, "trainingsched", f)), f);
  assert.match(fs.readFileSync(path.join(ROOT, "trainingsched/CHANGELOG.md"), "utf8"), new RegExp(`## ${version.replace(/\./g, "\\.")}`));
});

test("the page only uses relative addresses (ingress serves it under a path)", () => {
  for (const f of ["app/app.js", "app/index.html", "app/sw.js", "app/manifest.webmanifest"]) {
    const s = fs.readFileSync(path.join(ROOT, f), "utf8");
    assert.doesNotMatch(s, /(fetch|EventSource|register|api|post|put)\(\s*["'`]\//, f);
    assert.doesNotMatch(s, /(href|src)="\//, f);
    assert.doesNotMatch(s, /from\s+["']\//, f);
  }
});
