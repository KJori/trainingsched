import test from "node:test";
import assert from "node:assert/strict";
import { makePlanner, addDays, weekOf, areaStatus, eventOutlook } from "../shared/plan.js";

const START = "2027-01-04"; // a Monday
const runner = (extra = {}) => ({
  name: "Robin", pronoun: "they", hrMax: 190, hrRest: 55, planStart: START, restDays: [0, 4],
  sports: { run: { on: true, days: [1, 3, 6], longDay: 6, startMin: 100, capMin: 300 } },
  areas: [{ id: "ach", label: "Left achilles", sports: ["run"] }],
  ...extra,
});
let n = 0;
const run = (date, min, more = {}) => ({ id: `a${n++}`, date, sport: "run", durationS: min * 60, movingS: min * 60, km: min / 6.5, ...more });
const ci = (date, pain, more = {}) => ({ id: `c${n++}`, date, kind: "session", pain: { ach: pain }, flags: [], ...more });
// Does the planned week, with check-ins after each run.
function doWeek(pl, wk, acts, cis, pain = 0, frac = 1) {
  const plan = pl.planFor(wk);
  for (const d of plan.days) for (const it of d.items) if (it.sport === "run") { acts.push(run(d.date, Math.round(it.min * frac))); cis.push(ci(d.date, pain)); }
}

test("first week is the starting point, with runs never on back-to-back days", () => {
  const pl = makePlanner(runner({ sports: { run: { days: [1, 2, 3, 6], longDay: 6, startMin: 100, capMin: 300 } } }), [], []);
  const w = pl.planFor(START);
  assert.equal(w.sports.run.target, 100);
  const runDays = w.days.filter((d) => d.items.some((i) => i.sport === "run")).map((d) => d.day);
  for (let i = 1; i < runDays.length; i++) assert.ok(runDays[i] - runDays[i - 1] > 1, `runs on ${runDays}`);
  assert.ok(runDays.includes(6));
});

test("grows by at most 10% a week when done and pain-free, every third week easier", () => {
  const acts = [], cis = [];
  let wk = START, prev = null;
  const targets = [];
  for (let i = 0; i < 9; i++) {
    const pl = makePlanner(runner(), acts, cis);
    const w = pl.planFor(wk);
    targets.push(w.sports.run.target);
    if (prev && !w.deload && !prev.deload) assert.ok(w.sports.run.target <= prev.sports.run.target * 1.1 + 5, `week ${i}: ${prev.sports.run.target} → ${w.sports.run.target}`);
    if (w.deload) assert.ok(w.sports.run.target < prev.sports.run.target);
    doWeek(pl, wk, acts, cis, 0);
    prev = w; wk = addDays(wk, 7);
  }
  assert.ok(targets[8] > targets[0], `no growth at all: ${targets}`);
  assert.ok(targets[8] < targets[0] * 1.7, `too fast: ${targets}`);
});

test("lingering pain holds the plan; pain of 5 stops the sport", () => {
  const acts = [], cis = [];
  let pl = makePlanner(runner(), acts, cis);
  doWeek(pl, START, acts, cis, 0);
  pl = makePlanner(runner(), acts, cis);
  const w2 = addDays(START, 7);
  const before = pl.planFor(w2).sports.run.target;
  doWeek(pl, w2, acts, cis, 3); // 3/10 during
  pl = makePlanner(runner(), acts, cis);
  const w3 = pl.planFor(addDays(START, 14));
  assert.equal(w3.sports.run.base, pl.planFor(w2).sports.run.base, "held, not grown");
  assert.match(w3.sports.run.notes.join(" "), /Held/);
  cis.push(ci(addDays(START, 13), 5));
  pl = makePlanner(runner(), acts, cis);
  const stopped = pl.planFor(addDays(START, 14));
  assert.equal(stopped.sports.run.target, 0);
  assert.ok(before > 0);
  // once it settles, it comes back at about 60%, not where it was
  const back = makePlanner(runner(), acts, [...cis, ci(addDays(START, 20), 0), ci(addDays(START, 26), 0)]).planFor(addDays(START, 28)).sports.run;
  assert.ok(back.target > 0 && back.target <= before * 0.75, `${back.target} vs ${before}`);
});

test("pain the next morning or a warning sign is red; no check-ins means no growth", () => {
  const area = { id: "ach", label: "Achilles" };
  assert.equal(areaStatus(area, [{ date: "2027-01-10", kind: "morning", pain: { ach: 3 } }], "2027-01-11").status, "red");
  assert.equal(areaStatus(area, [{ date: "2027-01-10", kind: "morning", pain: { ach: 1 } }, { date: "2027-01-08", kind: "session", pain: { ach: 0 } }], "2027-01-11").status, "amber");
  const flagged = areaStatus(area, [{ date: "2027-01-10", kind: "session", pain: { ach: 1 }, flags: ["limp"] }], "2027-01-11");
  assert.equal(flagged.status, "red"); assert.equal(flagged.physio, true);
  assert.equal(areaStatus(area, [], "2027-01-11").status, "unknown");
  // 3/10 ten days ago: still not two quiet weeks
  const tenDays = areaStatus(area, [{ date: "2027-01-01", kind: "session", pain: { ach: 3 } }, { date: "2027-01-06", kind: "session", pain: { ach: 0 } }, { date: "2027-01-09", kind: "session", pain: { ach: 0 } }], "2027-01-11");
  assert.equal(tenDays.status, "amber"); assert.match(tenDays.reason, /two quiet weeks/);
  const acts = [];
  let pl = makePlanner(runner(), acts, []);
  doWeek(pl, START, acts, [], 0);
  pl = makePlanner(runner(), acts, []);
  assert.match(pl.planFor(addDays(START, 7)).sports.run.notes.join(" "), /check in/);
});

test("doing more than planned doesn't raise next week", () => {
  const a1 = [], c1 = [], a2 = [], c2 = [];
  doWeek(makePlanner(runner(), a1, c1), START, a1, c1, 0, 1);
  doWeek(makePlanner(runner(), a2, c2), START, a2, c2, 0, 1.6);
  const w1 = makePlanner(runner(), a1, c1).planFor(addDays(START, 7)).sports.run.target;
  const w2 = makePlanner(runner(), a2, c2).planFor(addDays(START, 7)).sports.run.target;
  assert.equal(w2, w1);
});

test("doing much less steps back a little instead of piling it on", () => {
  const acts = [], cis = [];
  doWeek(makePlanner(runner(), acts, cis), START, acts, cis, 0, 0.3);
  const w = makePlanner(runner(), acts, cis).planFor(addDays(START, 7)).sports.run;
  assert.ok(w.target < 100, `${w.target}`);
  assert.match(w.notes.join(" "), /Stepped back/);
});

test("one hard session at most, never next to the long one, none after two hard sessions", () => {
  const p = runner({ hard: { sport: "run", day: 5, type: "strides" } }); // Saturday, next to Sunday's long run
  const pl = makePlanner(p, [], [{ date: addDays(START, -2), kind: "session", pain: { ach: 0 } }, { date: addDays(START, -5), kind: "session", pain: { ach: 0 } }]);
  const w = pl.planFor(START);
  const hard = w.days.flatMap((d) => d.items.filter((i) => i.type === "strides").map(() => d.day));
  assert.ok(hard.length <= 1);
  if (hard.length) assert.ok(Math.abs(hard[0] - 6) > 1, `hard on ${hard[0]}`);
  // two hard sessions last week: no hard session this week
  const acts = [run(addDays(START, 1), 40, { kind: "race" }), run(addDays(START, 3), 40, { hardMin: 12 })];
  const cis = [ci(addDays(START, 1), 0), ci(addDays(START, 3), 0), ci(addDays(START, 6), 0)];
  const w2 = makePlanner({ ...p, hard: { sport: "run", day: 2 } }, acts, cis).planFor(addDays(START, 7));
  assert.equal(w2.hard, null);
  assert.match(w2.notes.join(" "), /already had 2 hard/);
});

test("an event caps and tapers the long run, never speeds the build up", () => {
  const ev = { name: "Trail", sport: "run", km: 13, date: addDays(START, 7 * 10 + 5) };
  const acts = [], cis = [];
  const withEv = [], without = [];
  let wk = START;
  for (let i = 0; i < 11; i++) {
    const pl = makePlanner(runner(), acts, cis, { events: [ev] });
    const pl0 = makePlanner(runner(), acts, cis);
    withEv.push(pl.planFor(wk).sports.run); without.push(pl0.planFor(wk).sports.run);
    if (i === 0) {
      const o = eventOutlook(runner(), pl, ev, wk);
      assert.ok(o && ["on track", "tight", "not safely"].includes(o.state));
    }
    doWeek(pl, wk, acts, cis, 0);
    wk = addDays(wk, 7);
  }
  for (let i = 0; i < 11; i++) assert.ok(withEv[i].long <= without[i].long + 0.01, `week ${i}`);
  assert.equal(withEv[10].long, 0, "race week has no long run");
  assert.ok(withEv[9].target < withEv[7].target, "taper is lighter than the last full week");
  // after the race and its recovery week, it picks up where it was, not where it would have grown to
  const pl = makePlanner(runner(), acts, cis, { events: [ev] });
  assert.ok(pl.planFor(addDays(START, 7 * 12)).sports.run.target <= withEv[7].target * 1.1 + 5);
});

test("an accepted easing applies; a factor above 1 is ignored", () => {
  const adj = [{ week: START, sport: "run", factor: 0.5, status: "accepted", note: "x" }, { week: START, factor: 1.5, status: "accepted" }];
  const w = makePlanner(runner(), [], [], { adjustments: adj }).planFor(START);
  assert.equal(w.sports.run.target, 50);
});

test("today: morning pain swaps the session for rest", () => {
  const p = runner();
  const d = addDays(START, 1);
  const pl = makePlanner(p, [], [{ date: d, kind: "morning", pain: { ach: 4 } }]);
  const t = pl.today(d);
  assert.ok(t.items.length && t.items.every((i) => i.swap === "rest"));
});

test("a sport on a single day gets the whole week's minutes there", () => {
  const p = runner({ sports: { ride: { on: true, days: [5], longDay: 5, startMin: 90, capMin: 300 } }, areas: [] });
  const w = makePlanner(p, [], []).planFor(START);
  assert.equal(w.days[5].items.reduce((s, i) => s + i.min, 0), 90);
  assert.equal(w.sports.ride.long, 90);
});
