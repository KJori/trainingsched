// The phone app's side of the server (docs/PHONE-API.md): pairing tokens, the 14-day plan, and meal photos.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { makePlanner, addDays, weekOf, dayIdx, describeItem, enrich } from "../shared/plan.js";

export const PHOTO_ID = /^[A-Za-z0-9-]{8,64}$/;
export const MAX_PHOTO = 12 * 1024 * 1024;
export const newToken = () => crypto.randomBytes(32).toString("base64url");
export const hashToken = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");

// Pairing link: trainingsched://pair?c=<base64url(JSON)>
export function pairingLink({ name, urls, token }) {
  return `trainingsched://pair?c=${Buffer.from(JSON.stringify({ v: 1, name, urls, token })).toString("base64url")}`;
}

// At most 20 wrong tokens a minute from one address.
const fails = new Map();
export function tooManyFailures(ip) {
  const now = Date.now(), f = (fails.get(ip) || []).filter((t) => now - t < 60000);
  fails.set(ip, f);
  return f.length >= 20;
}
export function noteFailure(ip) { const f = fails.get(ip) || []; f.push(Date.now()); fails.set(ip, f); }

// The next 14 days for the phone. Today's items follow this morning's check; later days are the plan as it stands.
export function phonePlan(person, data, today) {
  const on = { training: true, ...(person.parts || {}) };
  if (!on.training) return { training: false, days: [] };
  const p = { ...person };
  const planner = makePlanner(p, enrich(p, data.activities), data.checkins, { events: data.events, adjustments: data.adjustments });
  const days = [];
  for (let i = 0; i < 14; i++) {
    const date = addDays(today, i);
    let day;
    if (i === 0) {
      const t = planner.today(date);
      if (!t) { days.push({ date, rest: false, items: [] }); continue; }
      day = { rest: t.rest, items: t.items };
    } else {
      const plan = planner.planFor(weekOf(date));
      if (!plan) { days.push({ date, rest: false, items: [] }); continue; }
      const d = plan.days[dayIdx(date)];
      day = { rest: d.rest, items: d.items };
    }
    days.push({
      date, rest: day.rest,
      items: day.items.map((it) => ({ sport: it.sport, type: it.swap === "rest" ? "rest" : it.type, min: it.min, text: it.swap === "rest" ? "Rest today, or something that doesn't hurt at all" : describeItem(it, p), why: it.why || "" })),
    });
  }
  return { training: true, days };
}

export function savePhoto(dataDir, pid, id, buf) {
  const dir = path.join(dataDir, "photos", pid);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jpg`);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
  return file;
}
export const photoFile = (dataDir, pid, id) => path.join(dataDir, "photos", pid, `${id}.jpg`);
export const isJpeg = (buf) => buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
