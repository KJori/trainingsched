// Reading activity files: FIT (also inside the zip Garmin sends), GPX and TCX.
// Everything ends up as one series (seconds from the start, heart rate, power, distance, altitude, speed)
// and is then summarised the same way, whatever the file came from.
import zlib from "node:zlib";

// ---------- zip: Garmin's download is a zip with one .fit inside ----------
export function unzipFirst(buf) {
  if (buf.readUInt32LE(0) !== 0x04034b50) return null;
  // Sizes in the local header can be zero when a data descriptor is used; the central directory has them.
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let method, csize, nameLen, extraLen, offset = 0;
  if (eocd >= 0) {
    const cd = buf.readUInt32LE(eocd + 16);
    method = buf.readUInt16LE(cd + 10); csize = buf.readUInt32LE(cd + 20);
    offset = buf.readUInt32LE(cd + 42);
  } else {
    method = buf.readUInt16LE(8); csize = buf.readUInt32LE(18);
  }
  nameLen = buf.readUInt16LE(offset + 26); extraLen = buf.readUInt16LE(offset + 28);
  const start = offset + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + csize);
  if (method === 0) return Buffer.from(data);
  if (method === 8) return zlib.inflateRawSync(data);
  throw new Error(`Unsupported zip compression ${method}`);
}

// ---------- FIT ----------
const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z
const BASE = {
  0x00: [1, "u8", 0xff], 0x01: [1, "s8", 0x7f], 0x02: [1, "u8", 0xff], 0x0a: [1, "u8", 0], 0x0d: [1, "u8", 0xff],
  0x83: [2, "s16", 0x7fff], 0x84: [2, "u16", 0xffff], 0x8b: [2, "u16", 0],
  0x85: [4, "s32", 0x7fffffff], 0x86: [4, "u32", 0xffffffff], 0x8c: [4, "u32", 0],
  0x88: [4, "f32", null], 0x89: [8, "f64", null],
};
function readVal(buf, pos, type, le) {
  switch (type) {
    case "u8": return buf.readUInt8(pos);
    case "s8": return buf.readInt8(pos);
    case "u16": return le ? buf.readUInt16LE(pos) : buf.readUInt16BE(pos);
    case "s16": return le ? buf.readInt16LE(pos) : buf.readInt16BE(pos);
    case "u32": return le ? buf.readUInt32LE(pos) : buf.readUInt32BE(pos);
    case "s32": return le ? buf.readInt32LE(pos) : buf.readInt32BE(pos);
    case "f32": return le ? buf.readFloatLE(pos) : buf.readFloatBE(pos);
    case "f64": return le ? buf.readDoubleLE(pos) : buf.readDoubleBE(pos);
  }
  return null;
}
const FIT_SPORT = { 1: "run", 2: "ride", 5: "swim", 11: "walk", 17: "walk", 31: "climb", 4: "strength", 10: "strength", 20: "strength" };

export function parseFit(buf) {
  if (buf.length < 12) throw new Error("File too short to be FIT");
  const hsize = buf[0];
  if (buf.toString("ascii", 8, 12) !== ".FIT") throw new Error("Not a FIT file");
  const end = Math.min(buf.length, hsize + buf.readUInt32LE(4));
  const defs = {};
  let pos = hsize, lastTs = 0;
  const recs = [], sessions = [];
  while (pos < end) {
    const h = buf[pos++];
    let local, ts = null;
    if (h & 0x80) {
      local = (h >> 5) & 3;
      const off = h & 0x1f;
      ts = lastTs + ((off - (lastTs & 0x1f)) & 0x1f);
    } else if (h & 0x40) {
      local = h & 0x0f;
      const le = buf[pos + 1] === 0;
      const global = le ? buf.readUInt16LE(pos + 2) : buf.readUInt16BE(pos + 2);
      const n = buf[pos + 4];
      pos += 5;
      const fields = [];
      for (let i = 0; i < n; i++, pos += 3) fields.push({ num: buf[pos], size: buf[pos + 1], base: buf[pos + 2] });
      let devSize = 0;
      if (h & 0x20) { const nd = buf[pos++]; for (let i = 0; i < nd; i++, pos += 3) devSize += buf[pos + 1]; }
      defs[local] = { global, le, fields, devSize };
      continue;
    } else local = h & 0x0f;
    const def = defs[local];
    if (!def) throw new Error("FIT data before its definition");
    const v = {};
    for (const f of def.fields) {
      const b = BASE[f.base];
      if (b && f.size === b[0]) {
        const x = readVal(buf, pos, b[1], def.le);
        if (x !== b[2] && !(b[1].startsWith("f") && !Number.isFinite(x))) v[f.num] = x;
      }
      pos += f.size;
    }
    pos += def.devSize;
    if (v[253] != null) lastTs = v[253];
    if (ts != null) v[253] = ts, (lastTs = ts);
    if (def.global === 20 && v[253] != null) {
      recs.push({
        ts: v[253], hr: v[3] ?? null, p: v[7] ?? null,
        d: v[5] != null ? v[5] / 100 : null,
        v: v[73] != null ? v[73] / 1000 : v[6] != null ? v[6] / 1000 : null,
        e: v[78] != null ? v[78] / 5 - 500 : v[2] != null ? v[2] / 5 - 500 : null,
        lat: v[0] ?? null,
      });
    } else if (def.global === 18) {
      sessions.push({
        sport: v[5], sub: v[6], start: v[2], elapsed: v[7] != null ? v[7] / 1000 : null, timer: v[8] != null ? v[8] / 1000 : null,
        dist: v[9] != null ? v[9] / 100 : null, avgHr: v[16] ?? null, maxHr: v[17] ?? null, avgP: v[20] ?? null, np: v[34] ?? null, ascent: v[22] ?? null,
      });
    }
  }
  if (!recs.length && !sessions.length) throw new Error("No records in the FIT file");
  const t0 = recs.length ? recs[0].ts : sessions[0].start;
  const s = sessions[0] || {};
  return {
    startUnix: (t0 + FIT_EPOCH),
    sport: FIT_SPORT[s.sport] || null,
    indoor: [6, 13, 58].includes(s.sub) || (recs.length > 0 && !recs.some((r) => r.lat != null)),
    totals: s.sport != null ? { elapsedS: s.elapsed, movingS: s.timer, m: s.dist, avgHr: s.avgHr, maxHr: s.maxHr, avgPower: s.avgP, np: s.np, ascent: s.ascent } : null,
    series: recs.map((r) => ({ t: r.ts - t0, hr: r.hr, p: r.p, d: r.d, v: r.v, e: r.e })),
  };
}

// ---------- GPX / TCX ----------
const tag = (s, name) => { const m = s.match(new RegExp(`<(?:\\w+:)?${name}[^>]*>([^<]*)<`, "i")); return m ? m[1].trim() : null; };
const hav = (a, b) => {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
export function parseGpx(text) {
  const pts = [...text.matchAll(/<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/gi)].map((m) => {
    const lat = +(m[1].match(/lat="([^"]+)"/) || [])[1], lon = +(m[1].match(/lon="([^"]+)"/) || [])[1];
    const time = tag(m[2], "time"), hr = tag(m[2], "hr"), p = tag(m[2], "power"), e = tag(m[2], "ele");
    return { lat, lon, ts: time ? Date.parse(time) / 1000 : null, hr: hr ? +hr : null, p: p ? +p : null, e: e != null ? +e : null };
  }).filter((p) => p.ts != null);
  if (!pts.length) throw new Error("No timed track points in the GPX file");
  let d = 0;
  const series = pts.map((p, i) => {
    if (i && Number.isFinite(p.lat) && Number.isFinite(pts[i - 1].lat)) d += hav(pts[i - 1], p);
    return { t: p.ts - pts[0].ts, hr: p.hr, p: p.p, d, v: null, e: p.e };
  });
  const type = (tag(text, "type") || "").toLowerCase();
  return { startUnix: pts[0].ts, sport: guessSport(type), indoor: !pts.some((p) => Number.isFinite(p.lat)), totals: null, series, name: tag(text, "name") };
}
export function parseTcx(text) {
  const sportAttr = ((text.match(/<Activity\s+Sport="([^"]+)"/i) || [])[1] || "").toLowerCase();
  const pts = [...text.matchAll(/<Trackpoint>([\s\S]*?)<\/Trackpoint>/gi)].map((m) => {
    const s = m[1];
    const hrM = s.match(/<HeartRateBpm>\s*<Value>([^<]+)<\/Value>/i);
    const time = tag(s, "Time"), dist = tag(s, "DistanceMeters"), alt = tag(s, "AltitudeMeters"), w = tag(s, "Watts"), sp = tag(s, "Speed");
    return { ts: time ? Date.parse(time) / 1000 : null, hr: hrM ? +hrM[1] : null, d: dist != null ? +dist : null, e: alt != null ? +alt : null, p: w != null ? +w : null, v: sp != null ? +sp : null, pos: /<Position>/i.test(s) };
  }).filter((p) => p.ts != null);
  if (!pts.length) throw new Error("No timed track points in the TCX file");
  return {
    startUnix: pts[0].ts, sport: guessSport(sportAttr), indoor: !pts.some((p) => p.pos), totals: null,
    series: pts.map((p) => ({ t: p.ts - pts[0].ts, hr: p.hr, p: p.p, d: p.d, v: p.v, e: p.e })),
  };
}
function guessSport(s) {
  if (/run|jog/.test(s)) return "run";
  if (/bik|cycl|ride/.test(s)) return "ride";
  if (/walk|hik/.test(s)) return "walk";
  if (/swim/.test(s)) return "swim";
  if (/climb|boulder/.test(s)) return "climb";
  return null;
}
export function parseAny(buf, filename = "") {
  const lower = filename.toLowerCase();
  if (buf.readUInt32LE(0) === 0x04034b50) return parseFit(unzipFirst(buf));
  if (buf.length >= 12 && buf.toString("ascii", 8, 12) === ".FIT") return parseFit(buf);
  const text = buf.toString("utf8");
  if (/<TrainingCenterDatabase/i.test(text) || lower.endsWith(".tcx")) return parseTcx(text);
  if (/<gpx/i.test(text) || lower.endsWith(".gpx")) return parseGpx(text);
  throw new Error("Unknown file type: send a .fit, .gpx or .tcx file");
}

// ---------- summary ----------
// hrHist and pHist keep seconds per bucket, so zones can be worked out again when heart rate or FTP settings change.
export const HR_HIST = { from: 60, step: 5, n: 32 };
export const P_HIST = { from: 0, step: 20, n: 40 };
export function summarize(parsed) {
  const s = parsed.series;
  const out = { durationS: 0, movingS: 0, km: null, elevGain: null, avgHr: null, maxHr: null, avgPower: null, np: null, hrHist: null, pHist: null, profile: null, best: {} };
  if (s.length) {
    out.durationS = Math.round(s[s.length - 1].t);
    const hrH = new Array(HR_HIST.n).fill(0), pH = new Array(P_HIST.n).fill(0);
    let moving = 0, hrSum = 0, hrT = 0, maxHr = 0, pSum = 0, pT = 0, gain = 0, ref = null;
    const pSec = [];
    for (let i = 1; i < s.length; i++) {
      const dt = s[i].t - s[i - 1].t;
      if (dt <= 0) continue;
      const counted = Math.min(dt, 10);
      const dd = s[i].d != null && s[i - 1].d != null ? s[i].d - s[i - 1].d : null;
      const still = (dd != null && dd / dt < 0.5 && !(s[i].p > 0)) || dt > 30;
      if (!still) moving += counted;
      const hr = s[i].hr;
      if (hr > 0 && !still) { hrSum += hr * counted; hrT += counted; maxHr = Math.max(maxHr, hr); hrH[Math.max(0, Math.min(HR_HIST.n - 1, Math.floor((hr - HR_HIST.from) / HR_HIST.step)))] += counted; }
      const p = s[i].p;
      if (p != null && !still) { pSum += p * counted; pT += counted; pH[Math.max(0, Math.min(P_HIST.n - 1, Math.floor(p / P_HIST.step)))] += counted; }
      if (p != null) for (let k = 0; k < Math.min(dt, 30); k++) pSec.push(p);
      const e = s[i].e;
      if (e != null) { if (ref == null) ref = e; else if (e > ref + 2) { gain += e - ref; ref = e; } else if (e < ref - 2) ref = e; }
    }
    out.movingS = Math.round(moving) || out.durationS;
    const lastD = [...s].reverse().find((x) => x.d != null);
    out.km = lastD ? Math.round(lastD.d / 10) / 100 : null;
    out.elevGain = s.some((x) => x.e != null) ? Math.round(gain) : null;
    if (hrT > 60) { out.avgHr = Math.round(hrSum / hrT); out.maxHr = maxHr; out.hrHist = hrH.map(Math.round); }
    if (pT > 60) {
      out.avgPower = Math.round(pSum / pT); out.pHist = pH.map(Math.round);
      const roll = (w) => { let best = 0, sum = 0; for (let i = 0; i < pSec.length; i++) { sum += pSec[i]; if (i >= w) sum -= pSec[i - w]; if (i >= w - 1) best = Math.max(best, sum / w); } return Math.round(best); };
      out.best = { p1: roll(60), p5: roll(300), p20: roll(1200) };
      if (pSec.length >= 30) { let sum = 0, acc = 0, n = 0; for (let i = 0; i < pSec.length; i++) { sum += pSec[i]; if (i >= 30) sum -= pSec[i - 30]; if (i >= 29) { acc += (sum / 30) ** 4; n++; } } out.np = Math.round((acc / n) ** 0.25); }
    }
    out.profile = profileOf(s);
  }
  const t = parsed.totals;
  if (t) {
    if (t.movingS) out.movingS = Math.round(t.movingS);
    if (t.elapsedS) out.durationS = Math.round(t.elapsedS);
    if (t.m != null) out.km = Math.round(t.m / 10) / 100;
    if (t.avgHr) out.avgHr = t.avgHr; if (t.maxHr) out.maxHr = t.maxHr;
    if (t.avgPower) out.avgPower = t.avgPower; if (t.np) out.np = t.np;
    if (t.ascent != null) out.elevGain = t.ascent;
  }
  return out;
}
// About 150 points for the chart: minutes, heart rate, power, speed (km/h).
function profileOf(s) {
  const T = s[s.length - 1].t; if (!T) return null;
  const n = Math.min(150, s.length), step = T / n;
  const prof = { t: [], h: [], p: [], v: [] };
  let j = 0;
  for (let k = 0; k < n; k++) {
    const a = k * step, b = a + step;
    let hs = 0, hn = 0, ps = 0, pn = 0, d0 = null, d1 = null;
    while (j < s.length && s[j].t < b) {
      const x = s[j];
      if (x.hr > 0) { hs += x.hr; hn++; }
      if (x.p != null) { ps += x.p; pn++; }
      if (x.d != null) { if (d0 == null) d0 = x.d; d1 = x.d; }
      j++;
    }
    prof.t.push(Math.round(a / 6) / 10);
    prof.h.push(hn ? Math.round(hs / hn) : null);
    prof.p.push(pn ? Math.round(ps / pn) : null);
    prof.v.push(d0 != null && d1 > d0 ? Math.round((d1 - d0) / step * 36) / 10 : null);
  }
  if (prof.p.every((x) => x == null)) delete prof.p;
  if (prof.h.every((x) => x == null)) delete prof.h;
  if (prof.v.every((x) => x == null)) delete prof.v;
  return prof;
}
