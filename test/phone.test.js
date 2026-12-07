// The phone API (docs/PHONE-API.md) against the real server, as a Home Assistant app.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { phonePlan } from "../server/phone.js";
import { addDays, weekOf } from "../shared/plan.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7), Buffer.from([0xff, 0xd9])]);

function start(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-phone-"));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const proc = spawn(process.execPath, [path.join(ROOT, "server/server.js")], { env: { ...process.env, PORT: String(port), DATA_DIR: dir, SUPERVISOR_TOKEN: "s", SUPERVISOR_CORE_URL: "http://127.0.0.1:9/core", ...env }, stdio: ["ignore", "ignore", "pipe"] });
  proc.stderr.on("data", (d) => process.stderr.write(d));
  const base = `http://127.0.0.1:${port}`;
  return {
    base, dir,
    async up() { for (let i = 0; i < 50; i++) { try { if ((await fetch(`${base}/healthz`)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); } throw new Error("no start"); },
    stop() { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
let srv, locked;
test.before(async () => { srv = start({ INGRESS_GATEWAY: "127.0.0.1" }); locked = start({ INGRESS_GATEWAY: "172.30.32.2" }); await srv.up(); await locked.up(); });
test.after(() => { srv.stop(); locked.stop(); });

const web = async (method, p, body) => {
  const r = await fetch(srv.base + p, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const phone = async (token, method, p, { body, headers = {} } = {}, s = srv) => {
  const r = await fetch(s.base + p, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body });
  return { status: r.status, body: await r.json().catch(() => null) };
};

let pid, token, devId;
test("pairing needs an address, then gives a link with a token", async () => {
  pid = (await web("POST", "/api/people", { name: "Sam", parts: { training: true, food: true } })).body.id;
  await web("PUT", `/api/people/${pid}`, { planStart: weekOf(addDays(new Date().toISOString().slice(0, 10), -7)), restDays: [3], sports: { run: { on: true, days: [1, 5], longDay: 5, startMin: 60, capMin: 200 } } });
  assert.equal((await web("POST", `/api/people/${pid}/devices`, { name: "Pixel" })).status, 400, "no address yet");
  assert.equal((await web("PUT", "/api/phone-settings", { urls: ["http://192.168.1.10:8095/some/path"] })).status, 400);
  assert.deepEqual((await web("PUT", "/api/phone-settings", { urls: ["http://192.168.1.10:8095/", "https://health.example.org"] })).body.urls, ["http://192.168.1.10:8095", "https://health.example.org"]);
  const r = await web("POST", `/api/people/${pid}/devices`, { name: "Pixel" });
  assert.equal(r.status, 201);
  const m = r.body.link.match(/^trainingsched:\/\/pair\?c=([A-Za-z0-9_-]+)$/);
  const c = JSON.parse(Buffer.from(m[1], "base64url").toString());
  assert.deepEqual(Object.keys(c).sort(), ["name", "token", "urls", "v"]);
  assert.equal(c.v, 1); assert.equal(c.name, "Sam"); assert.equal(c.token.length, 43);
  token = c.token; devId = r.body.id;
  const secrets = fs.readFileSync(path.join(srv.dir, "secrets.json"), "utf8");
  assert.ok(!secrets.includes(token), "only a hash is kept");
  assert.ok(!JSON.stringify((await web("GET", `/api/people/${pid}`)).body).includes(token));
});

test("hello and the 14-day plan", async () => {
  assert.equal((await phone(null, "GET", "/api/phone/v1/hello")).status, 401);
  assert.equal((await phone("nope", "GET", "/api/phone/v1/hello")).status, 401);
  const h = await phone(token, "GET", "/api/phone/v1/hello");
  assert.equal(h.status, 200); assert.equal(h.body.person, "Sam"); assert.match(h.body.version, /^\d+\.\d+\.\d+$/);
  const p = await phone(token, "GET", "/api/phone/v1/plan");
  assert.equal(p.body.training, true); assert.equal(p.body.days.length, 14);
  assert.ok(p.body.days.some((d) => d.items.some((i) => /run/i.test(i.text))));
  const dev = (await web("GET", `/api/people/${pid}`)).body.devices[0];
  assert.equal(dev.name, "Pixel"); assert.ok(dev.lastSeen);
});

test("photos: JPEG only, an id and a time, safe to send twice, size limit", async () => {
  const send = (id, body = JPEG, takenAt = "2027-01-05T12:31:00+01:00") => phone(token, "POST", "/api/phone/v1/photos", { body, headers: { "content-type": "image/jpeg", "x-photo-id": id, "x-taken-at": takenAt } });
  assert.equal((await send("bad id!")).status, 400);
  assert.equal((await send("photo-0001", JPEG, "yesterday")).status, 400);
  assert.equal((await send("photo-0001", Buffer.from("<html>"))).status, 400);
  const a = await send("photo-0001");
  assert.equal(a.status, 201); assert.deepEqual(a.body, { id: "photo-0001", new: true });
  const b = await send("photo-0001");
  assert.equal(b.status, 200); assert.equal(b.body.new, false);
  const big = await send("photo-0002", Buffer.concat([JPEG, Buffer.alloc(13 * 1024 * 1024)])).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
  const d = (await web("GET", `/api/people/${pid}`)).body;
  assert.equal(d.photos.length, 1);
  assert.equal(d.photos[0].date, "2027-01-05");
  assert.equal(d.photos[0].time, "12:31", "the phone's local time, whatever the server's time zone");
  const img = await fetch(`${srv.base}/api/people/${pid}/photos/photo-0001.jpg`);
  assert.equal(img.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), JPEG);
});

test("outside Home Assistant only the phone API answers", async () => {
  assert.equal((await phone(null, "GET", "/api/state", {}, locked)).status, 403);
  assert.equal((await phone(null, "GET", "/", {}, locked)).status, 403);
  assert.equal((await phone("x", "GET", "/api/phone/v1/hello", {}, locked)).status, 401);
});

test("too many wrong tokens from one address are slowed down", async () => {
  let last;
  for (let i = 0; i < 22; i++) last = await phone(`wrong-${i}`, "GET", "/api/phone/v1/hello", {}, locked);
  assert.equal(last.status, 429);
});

test("unpairing stops the phone at once; deleting the person removes the photos", async () => {
  assert.equal((await web("DELETE", `/api/people/${pid}/devices/${devId}`)).status, 200);
  assert.equal((await phone(token, "GET", "/api/phone/v1/hello")).status, 401);
  assert.ok(fs.existsSync(path.join(srv.dir, "photos", pid, "photo-0001.jpg")));
  await web("DELETE", `/api/people/${pid}`);
  assert.ok(!fs.existsSync(path.join(srv.dir, "photos", pid)));
});

test("phonePlan: training off, and today's session swapped by morning pain", () => {
  assert.deepEqual(phonePlan({ parts: { training: false } }, {}, "2027-01-05"), { training: false, days: [] });
  const person = { planStart: "2027-01-04", restDays: [3], sports: { run: { on: true, days: [1], longDay: 1, startMin: 40, capMin: 100 } }, areas: [{ id: "a", label: "Knee", sports: ["run"] }] };
  const data = { activities: [], checkins: [{ date: "2027-01-05", kind: "morning", pain: { a: 4 } }], events: [], adjustments: [] };
  const p = phonePlan(person, data, "2027-01-05");
  assert.equal(p.days[0].items[0].type, "rest");
  assert.match(p.days[0].items[0].text, /Rest today/);
  assert.equal(p.days[7].date, "2027-01-12");
  assert.match(p.days[7].items[0].text, /run/i);
});
