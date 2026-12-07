import test from "node:test";
import assert from "node:assert/strict";
import { parseAny, summarize, unzipFirst } from "../server/files.js";
import { hardMinOf } from "../shared/plan.js";
import { makeFit, zipOne } from "./fitgen.js";

test("reads a FIT file: heart rate, distance, sport, compressed timestamps", () => {
  const fit = makeFit({ seconds: 1800, sport: 1, speed: 2.8 });
  const p = parseAny(fit, "x.fit");
  assert.equal(p.sport, "run");
  assert.equal(p.series.length, 1800 / 5 + 2);
  assert.equal(p.series[p.series.length - 1].t, 1803);
  const s = summarize(p);
  assert.equal(s.movingS, 1800);
  assert.ok(Math.abs(s.km - 5.04) < 0.01, `${s.km}`);
  assert.ok(s.avgHr > 120 && s.avgHr < 140);
  assert.ok(s.profile.h.length > 100);
});

test("reads the zip Garmin sends", () => {
  const fit = makeFit({ seconds: 600 });
  assert.deepEqual(unzipFirst(zipOne("123_ACTIVITY.fit", fit)), fit);
  assert.equal(parseAny(zipOne("123_ACTIVITY.fit", fit), "123.zip").series.length, 600 / 5 + 2);
});

test("power: average, normalised, best efforts and hard minutes from a histogram", () => {
  // 10 min easy at 150 W, then 3 × 5 min at 300 W with 5 min easy between, then easy
  const power = (t) => (t >= 600 && t < 2100 && Math.floor((t - 600) / 300) % 2 === 0 ? 300 : 150);
  const s = summarize(parseAny(makeFit({ seconds: 2700, sport: 2, speed: 8, power, hr: (t) => (power(t) > 200 ? 172 : 125) }), "r.fit"));
  assert.ok(s.np > s.avgPower);
  assert.ok(s.best.p5 >= 295);
  const a = { sport: "ride", ...s };
  assert.equal(hardMinOf(a, { hrMax: 190, hrRest: 55 }), 15);
  assert.equal(hardMinOf(a, { ftp: 280 }), 15);
});

test("GPX and TCX", () => {
  const pts = Array.from({ length: 61 }, (_, i) => `<trkpt lat="52.${String(1000 + i).slice(1)}" lon="6.000"><ele>10</ele><time>${new Date(Date.UTC(2027, 0, 5, 7, 0, i * 10)).toISOString()}</time><extensions><gpxtpx:hr>140</gpxtpx:hr></extensions></trkpt>`).join("");
  const g = parseAny(Buffer.from(`<?xml version="1.0"?><gpx><trk><type>running</type><trkseg>${pts}</trkseg></trk></gpx>`), "a.gpx");
  assert.equal(g.sport, "run");
  const gs = summarize(g);
  assert.equal(gs.avgHr, 140);
  assert.ok(gs.km > 6 && gs.km < 7, `${gs.km}`);
  const tp = Array.from({ length: 31 }, (_, i) => `<Trackpoint><Time>${new Date(Date.UTC(2027, 0, 5, 7, 0, i * 20)).toISOString()}</Time><DistanceMeters>${i * 120}</DistanceMeters><HeartRateBpm><Value>130</Value></HeartRateBpm><Extensions><TPX><Watts>200</Watts></TPX></Extensions></Trackpoint>`).join("");
  const t = parseAny(Buffer.from(`<TrainingCenterDatabase><Activities><Activity Sport="Biking"><Lap><Track>${tp}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`), "b.tcx");
  assert.equal(t.sport, "ride");
  assert.equal(summarize(t).avgPower, 200);
});

test("rejects junk", () => {
  assert.throws(() => parseAny(Buffer.from("hello"), "x.txt"), /Unknown file type/);
});
