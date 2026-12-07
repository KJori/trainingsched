// The planning rules. Pure functions, used by the server (coach context, tests) and the page.
//
// The rules decide the load; the coach only explains them. In short:
// - Each sport grows from what was planned and actually done, never from a goal date.
//   Growth needs the last week done (at least 80%) and two pain-free weeks on every sore spot that sport loads.
// - Doing more than planned doesn't raise next week. Missing a week lowers it a little.
// - Every third week is easier. At most one hard session a week, never next to a long session.
// - Pain beats the plan: lingering or rising pain holds the sport, bad pain or a warning sign stops it.
// - Events cap and taper the build; they never speed it up.

export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const ENDURANCE = ["run", "ride"];
export const SPORTS = {
  run: { label: "Run", grow: 0.10, longStep: 10, longShare: 0.45, minSession: 20, startLongShare: 0.4 },
  ride: { label: "Ride", grow: 0.10, longStep: 20, longShare: 0.45, minSession: 30, startLongShare: 0.35 },
  climb: { label: "Climb" },
  swim: { label: "Swim" }, walk: { label: "Walk" }, strength: { label: "Strength" }, other: { label: "Other" },
};
export const FLAGS = {
  swelling: "Swelling",
  locking: "Locking or catching",
  givingway: "Giving way",
  night: "Pain at night or at rest",
  limp: "Limping or changing how I move",
};
const DELOAD = 0.7, DELOAD_LONG = 0.75, HOLD_BELOW = 0.8, STEP_BACK_BELOW = 0.5, STEP_BACK = 0.85;

// ---- dates (local calendar days as YYYY-MM-DD) ----
const toUTC = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
export const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d, n) => iso(toUTC(d) + n * 864e5);
export const dayIdx = (d) => (new Date(toUTC(d)).getUTCDay() + 6) % 7; // Mon = 0
export const weekOf = (d) => addDays(d, -dayIdx(d));
export const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 864e5);
export const todayLocal = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
const r5 = (m) => Math.max(0, Math.round(m / 5) * 5);

// ---- heart rate ----
export function hrZones(p) {
  const max = +p.hrMax || 0, rest = +p.hrRest || 0;
  if (!max) return null;
  const r = max - (rest || 60), b = rest || 60;
  const at = (f) => Math.round(b + f * r);
  return { easyTop: +p.easyHr || at(0.72), hardFrom: at(0.82), max };
}

// Minutes in the hard zone, from the heart-rate histogram (and on rides the power one, from 90% of FTP).
export function hardMinOf(a, p) {
  let hr = 0, pw = 0;
  const z = hrZones(p);
  if (z && a.hrHist) a.hrHist.forEach((s, i) => { if (60 + i * 5 >= z.hardFrom) hr += s; });
  if (+p.ftp && a.pHist && a.sport === "ride") a.pHist.forEach((s, i) => { if (i * 20 >= 0.9 * p.ftp) pw += s; });
  return Math.round(Math.max(hr, pw) / 60);
}
export const enrich = (p, acts) => acts.map((a) => (a.hrHist || a.pHist ? { ...a, hardMin: hardMinOf(a, p) } : a));

// ---- weight ----
// One weight per day: one typed in by hand wins, then the person's chosen source, then any other.
export function weightSeries(p, weights) {
  const pref = p.weight?.source;
  const rank = (w) => (w.source === "manual" ? 0 : w.source === pref ? 1 : 2);
  const byDate = new Map();
  for (const w of weights || []) { const cur = byDate.get(w.date); if (!cur || rank(w) < rank(cur)) byDate.set(w.date, w); }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}
// Day-to-day weight swings by a kilo or more, so the trend is a 7-day average, compared with four weeks earlier.
export function weightTrend(series, asOf) {
  const avg = (end) => { const xs = series.filter((w) => w.date <= end && daysBetween(w.date, end) < 7).map((w) => w.kg); return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length * 10) / 10 : null; };
  const last = series.filter((w) => w.date <= asOf).pop() || null;
  const now = avg(asOf), before = avg(addDays(asOf, -28));
  return { last, avg7: now, change28: now != null && before != null ? Math.round((now - before) * 10) / 10 : null };
}

// ---- what was done ----
export function minutesOf(a) { return Math.round((a.movingS || a.durationS || 0) / 60); }
export function sportOf(a) { return SPORTS[a.sport] ? a.sport : "other"; }

// A session counts as hard when it was a race, felt hard (RPE 7+), or spent 8+ minutes in the hard zone.
export function isHard(a, checkin) {
  if (a.kind === "race") return true;
  if (checkin && +checkin.rpe >= 7) return true;
  return (a.hardMin || 0) >= 8;
}

export function weekSummary(activities, checkinsByAct, wk) {
  const end = addDays(wk, 7);
  const out = { mins: {}, long: {}, hard: 0, count: {}, days: new Set() };
  for (const a of activities) {
    if (a.date < wk || a.date >= end) continue;
    const s = sportOf(a), m = minutesOf(a);
    out.mins[s] = (out.mins[s] || 0) + m;
    out.count[s] = (out.count[s] || 0) + 1;
    out.long[s] = Math.max(out.long[s] || 0, m);
    out.days.add(a.date);
    if (isHard(a, checkinsByAct[a.id])) out.hard++;
  }
  return out;
}

// ---- sore spots ----
// Each check-in: { date, kind: "session"|"morning", pain: { areaId: 0-10 }, flags: [..] }.
export function areaStatus(area, checkins, asOf) {
  const inDays = (c, n) => c.date <= asOf && daysBetween(c.date, asOf) < n;
  const mine = checkins.filter((c) => c.pain && c.pain[area.id] != null && c.date <= asOf)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.at || 0) - (b.at || 0)));
  const flagged = checkins.filter((c) => inDays(c, 7) && (c.flags || []).length && (!c.flagArea || c.flagArea === area.id));
  const last = mine[mine.length - 1];
  const base = { id: area.id, label: area.label, sports: area.sports || ENDURANCE, last: last ? { date: last.date, pain: last.pain[area.id], kind: last.kind } : null };
  if (flagged.length) return { ...base, status: "red", reason: `Warning sign: ${(flagged[flagged.length - 1].flags || []).map((f) => FLAGS[f] || f).join(", ").toLowerCase()}`, physio: true };
  const w7 = mine.filter((c) => inDays(c, 7)), w3m = mine.filter((c) => inDays(c, 3) && c.kind === "morning");
  const max7 = Math.max(0, ...w7.map((c) => c.pain[area.id]));
  const maxMorning = Math.max(0, ...w3m.map((c) => c.pain[area.id]));
  const redDays = new Set(mine.filter((c) => inDays(c, 14) && (c.pain[area.id] >= 5 || (c.kind === "morning" && c.pain[area.id] >= 3))).map((c) => c.date));
  if (max7 >= 5) return { ...base, status: "red", reason: `Pain ${max7}/10 in the last week`, physio: redDays.size >= 3 };
  if (maxMorning >= 3) return { ...base, status: "red", reason: `Still ${maxMorning}/10 the next morning`, physio: redDays.size >= 3 };
  const last3 = w7.slice(-3).map((c) => c.pain[area.id]);
  const rising = last3.length === 3 && last3[0] < last3[1] && last3[1] < last3[2] && last3[2] >= 2;
  if (max7 >= 3) return { ...base, status: "amber", reason: `Pain ${max7}/10 in the last week` };
  if (maxMorning >= 1) return { ...base, status: "amber", reason: `${maxMorning}/10 the morning after` };
  if (rising) return { ...base, status: "amber", reason: "Pain has gone up three times in a row" };
  if (redDays.size) return { ...base, status: "amber", reason: "Settling after a bad spell in the last two weeks" };
  const w14 = mine.filter((c) => inDays(c, 14));
  const max14 = Math.max(0, ...w14.map((c) => c.pain[area.id]));
  if (max14 >= 3) return { ...base, status: "amber", reason: `Was ${max14}/10 in the last two weeks: it needs two quiet weeks` };
  if (w14.length < 2) return { ...base, status: "unknown", reason: "Not enough check-ins in the last two weeks" };
  return { ...base, status: "green", reason: `${w14.length} check-ins, never above 2/10` };
}
const RANK = { green: 0, unknown: 1, amber: 2, red: 3 };
export function sportStatus(person, checkins, sport, asOf) {
  let worst = { status: "green", areas: [] };
  for (const area of person.areas || []) {
    if (!(area.sports || ENDURANCE).includes(sport)) continue;
    const st = areaStatus(area, checkins, asOf);
    worst.areas.push(st);
    if (RANK[st.status] > RANK[worst.status]) worst.status = st.status;
  }
  return worst;
}

// ---- events ----
export function easyPace(activities, asOf) {
  const runs = activities.filter((a) => a.sport === "run" && a.km > 1 && a.date <= asOf && daysBetween(a.date, asOf) < 42 && !(a.hardMin >= 8))
    .map((a) => minutesOf(a) / a.km).filter((p) => p > 3 && p < 12).sort((x, y) => x - y);
  return runs.length ? runs[Math.floor(runs.length / 2)] : 7;
}
function eventFor(events, sport, wk) {
  return (events || []).filter((e) => e.sport === sport && e.date >= wk).sort((a, b) => (a.date < b.date ? -1 : 1))[0] || null;
}
function recentEvent(events, sport, wk) {
  return (events || []).find((e) => e.sport === sport && e.date < wk && daysBetween(e.date, wk) <= 7) || null;
}
export function eventNeed(ev, activities, asOf) {
  if (ev.sport === "run") {
    const pace = easyPace(activities, asOf);
    const raceMin = ev.km * pace;
    return { pace, raceMin: Math.round(raceMin), longNeed: r5(Math.min(150, raceMin * 0.9)) };
  }
  const raceMin = ev.km / 25 * 60;
  return { raceMin: Math.round(raceMin), longNeed: r5(Math.min(330, raceMin * 0.8)) };
}

// ---- the plan ----
function defaults(p) {
  return {
    planStart: p.planStart || null,
    restDays: Array.isArray(p.restDays) && p.restDays.length ? p.restDays : [3],
    hard: p.hard || null, // { sport, day, type }
    sports: p.sports || {},
    areas: p.areas || [],
  };
}

export function makePlanner(person, activities, checkins, opts = {}) {
  const P = defaults(person);
  const events = opts.events || [];
  const adjustments = (opts.adjustments || []).filter((a) => a.status === "accepted");
  const checkinsByAct = {};
  for (const c of checkins) if (c.activityId) checkinsByAct[c.activityId] = c;
  const summaries = {};
  const summary = (wk) => (summaries[wk] ||= weekSummary(activities, checkinsByAct, wk));
  const memo = {};

  function sportWeek(sport, cfg, wk, prev, idx) {
    const S = SPORTS[sport];
    const notes = [];
    const st = sportStatus(P, checkins, sport, addDays(wk, -1));
    const start = +cfg.startMin || 60, cap = +cfg.capMin || start * 3;
    let base, long;
    const prevS = prev && prev.sports[sport];
    if (!prevS || prevS.base == null) {
      base = start;
      long = r5(start * S.startLongShare);
      notes.push("Starting point you set");
    } else {
      const done = summary(prev.week).mins[sport] || 0, doneLong = summary(prev.week).long[sport] || 0;
      const ratio = prevS.target ? done / prevS.target : 1;
      base = prevS.base; long = prevS.longBase;
      if (st.status !== "red" && prevS.status && prevS.status.status === "red") {
        base = Math.max(start * 0.5, base * 0.6); long = Math.max(start * S.startLongShare * 0.5, long * 0.6);
        notes.push("Coming back after a stop: restarts at about 60%");
      } else if (st.status === "red") {
        notes.push("On hold: " + st.areas.filter((a) => a.status === "red").map((a) => `${a.label.toLowerCase()} (${a.reason.toLowerCase()})`).join("; "));
      } else if (st.status === "amber" || st.status === "unknown") {
        notes.push(st.status === "unknown" ? "Held: check in on your sore spots so it can grow" : "Held: " + st.areas.filter((a) => a.status === "amber").map((a) => `${a.label.toLowerCase()} (${a.reason.toLowerCase()})`).join("; "));
      } else if (prevS.target && ratio < STEP_BACK_BELOW) {
        base = Math.max(start * 0.6, base * STEP_BACK); long = Math.max(start * S.startLongShare * 0.6, long * STEP_BACK);
        notes.push(`Stepped back a little: last week ${done} of ${prevS.target} min`);
      } else if (prevS.target && ratio < HOLD_BELOW) {
        notes.push(`Held: last week ${done} of ${prevS.target} min`);
      } else if (prev.deload || prevS.reduced) {
        notes.push(prev.deload ? "Picks up where it was before the easier week" : "Holds after a lighter week");
      } else {
        base = Math.min(cap, base * (1 + S.grow));
        if (!prevS.long || doneLong >= prevS.long * 0.8) long = long + S.longStep;
        notes.push(base >= cap ? "At the ceiling you set" : `Grows ${Math.round(S.grow * 100)}%: last week done and no pain`);
      }
    }
    long = Math.min(long, base * S.longShare);
    let target = base, longT = long, reduced = false;
    const deload = idx % 3 === 2;
    // events: cap the long session at what the event needs, taper, then recover
    const ev = eventFor(events, sport, wk);
    let evInfo = null;
    if (ev) {
      const need = eventNeed(ev, activities, addDays(wk, -1));
      const weeksTo = Math.floor(daysBetween(wk, ev.date) / 7);
      longT = Math.min(longT, need.longNeed);
      evInfo = { ...ev, ...need, weeksTo };
      if (weeksTo <= 1) reduced = true;
      if (weeksTo === 0) { target = base * 0.6; longT = 0; evInfo.raceWeek = true; notes.push(`Race week: ${ev.name}`); }
      else if (weeksTo === 1) { target = base * 0.8; longT = Math.min(longT, need.longNeed * 0.65); notes.push("Taper: easier week before the event"); }
    }
    const after = recentEvent(events, sport, wk);
    if (after) { reduced = true; target = base * 0.6; longT = Math.min(longT, base * 0.25); notes.push(`Recovery after ${after.name}`); }
    if (st.status === "red") { target = 0; longT = 0; }
    else if (deload && !(evInfo && evInfo.weeksTo <= 1)) { target *= DELOAD; longT *= DELOAD_LONG; }
    for (const adj of adjustments) if (adj.week === wk && (!adj.sport || adj.sport === sport) && adj.factor < 1) {
      target *= Math.max(0, adj.factor); longT *= Math.max(0, adj.factor); reduced = true;
      notes.push(`Eased: ${adj.note || "coach suggestion you accepted"}`);
    }
    return { sport, base, longBase: long, target: r5(target), long: r5(longT), status: st, notes, event: evInfo, reduced, deload: deload && !(evInfo && evInfo.weeksTo <= 1) };
  }

  function layout(plan) {
    const rest = new Set(P.restDays);
    const days = Array.from({ length: 7 }, (_, i) => ({ day: i, date: addDays(plan.week, i), rest: rest.has(i), items: [] }));
    const sessionsOf = {};
    for (const [sport, sw] of Object.entries(plan.sports)) {
      const cfg = P.sports[sport] || {};
      if (sport === "climb") {
        if (!sw.sessions) continue;
        const ds = (cfg.days || [1]).filter((d) => !rest.has(d)).slice(0, sw.sessions);
        for (const d of ds) days[d].items.push({ sport, type: "session", min: sw.sessionMin, note: sw.note || "" });
        continue;
      }
      if (!sw.target) continue;
      let ds = (cfg.days || []).filter((d) => !rest.has(d)).sort((a, b) => a - b);
      if (sport === "run") { // never run on back-to-back days (Sunday and Monday count as neighbours too)
        const near = (a, b) => Math.abs(a - b) === 1 || Math.abs(a - b) === 6;
        const keep = ds.includes(cfg.longDay) ? [cfg.longDay] : [];
        for (const d of ds) if (!keep.includes(d) && !keep.some((k) => near(k, d))) keep.push(d);
        if (keep.length < ds.length) plan.notes.push("Runs moved off back-to-back days");
        ds = keep.sort((a, b) => a - b);
      }
      const longDay = ds.includes(cfg.longDay) ? cfg.longDay : ds[ds.length - 1];
      const S = SPORTS[sport];
      let longMin = sw.long && longDay != null ? sw.long : 0;
      let others = ds.filter((d) => d !== longDay || !longMin);
      let left = sw.target - longMin;
      while (others.length && left / others.length < S.minSession) others = others.slice(0, -1);
      if (!others.length && longMin) { longMin = sw.target; left = 0; sw.long = longMin; } // a single day carries the whole week
      const each = others.length ? r5(left / others.length) : 0;
      if (longMin) days[longDay].items.push({ sport, type: "long", min: longMin });
      if (sw.event && sw.event.raceWeek) {
        const ed = daysBetween(plan.week, sw.event.date);
        days[ed].items.push({ sport, type: "event", min: sw.event.raceMin, name: sw.event.name, km: sw.event.km });
        others = others.filter((d) => Math.abs(d - ed) > 1);
      }
      for (const d of others) if (each > 0) days[d].items.push({ sport, type: "easy", min: each });
      sessionsOf[sport] = { longDay: longMin ? longDay : null };
    }
    // one hard session, if everything allows it
    const h = P.hard;
    plan.hard = null;
    if (h && h.sport && plan.sports[h.sport] && !plan.deload) {
      const sw = plan.sports[h.sport];
      const why = [];
      if (sw.status.status !== "green") why.push("a sore spot isn't settled");
      if (plan.prevHard >= 2) why.push(`last week already had ${plan.prevHard} hard sessions`);
      if (sw.event && sw.event.weeksTo === 0) why.push("race week");
      if (sw.notes.some((n) => n.startsWith("Recovery after"))) why.push("recovering from the event");
      const longDays = Object.values(sessionsOf).map((s) => s.longDay).filter((d) => d != null);
      let day = h.day;
      if (longDays.some((l) => Math.abs(l - day) <= 1)) {
        const alt = (P.sports[h.sport].days || []).find((d) => !rest.has(d) && !longDays.some((l) => Math.abs(l - d) <= 1));
        day = alt ?? null;
        if (day == null) why.push("no day that isn't next to a long session");
      }
      if (!why.length && day != null) {
        let item = days[day].items.find((i) => i.sport === h.sport && i.type === "easy");
        if (!item) { item = { sport: h.sport, type: "easy", min: h.sport === "run" ? 30 : 60 }; days[day].items.push(item); }
        item.type = h.type || (h.sport === "run" ? "strides" : "intervals");
        plan.hard = { sport: h.sport, day, type: item.type };
      } else if (why.length) plan.notes.push("No hard session this week: " + why.join(", "));
    } else if (h && plan.deload) plan.notes.push("No hard session in the easier week");
    plan.days = days;
    return plan;
  }

  function climbWeek(cfg, wk, prev) {
    const st = sportStatus(P, checkins, "climb", addDays(wk, -1));
    const max = +cfg.sessions || 2;
    let sessions = max, note = "";
    if (st.status === "red") { sessions = 0; note = "On hold"; }
    else if (st.status === "amber") { sessions = Math.max(1, max - 1); note = "Easy volume, no jumps or dynamic moves"; }
    return { sport: "climb", sessions, sessionMin: +cfg.sessionMin || 75, status: st, notes: note ? [note] : [], note, target: sessions * (+cfg.sessionMin || 75) };
  }

  function planFor(wk) {
    if (memo[wk]) return memo[wk];
    if (!P.planStart || wk < weekOf(P.planStart)) return null;
    const idx = Math.floor(daysBetween(weekOf(P.planStart), wk) / 7);
    const prev = idx > 0 ? planFor(addDays(wk, -7)) : null;
    const plan = { week: wk, idx, deload: idx % 3 === 2, sports: {}, notes: [], prevHard: prev ? summary(prev.week).hard : 0 };
    for (const [sport, cfg] of Object.entries(P.sports)) {
      if (!cfg || cfg.on === false) continue;
      if (ENDURANCE.includes(sport)) plan.sports[sport] = sportWeek(sport, cfg, wk, prev, idx);
      else if (sport === "climb") plan.sports.climb = climbWeek(cfg, wk, prev);
    }
    if (plan.deload) plan.notes.push("Easier week: every third week is about 30% lighter so your body catches up");
    return (memo[wk] = layout(plan));
  }

  // Today: the plan for today, adjusted by this morning's check-in.
  function today(date) {
    const plan = planFor(weekOf(date));
    if (!plan) return null;
    const day = plan.days[dayIdx(date)];
    const morning = checkins.filter((c) => c.date === date && c.kind === "morning").pop();
    const items = day.items.map((it) => {
      const st = sportStatus(P, checkins, it.sport, date);
      const sore = (P.areas || []).filter((a) => (a.sports || ENDURANCE).includes(it.sport));
      const mp = morning ? Math.max(0, ...sore.map((a) => +(morning.pain || {})[a.id] || 0)) : null;
      if (st.status === "red" || (mp != null && mp >= 3) || (morning && (morning.flags || []).length && sore.length)) return { ...it, swap: "rest", why: "Rest it today, or do something that doesn't hurt at all" };
      if (st.status === "amber" || (mp != null && mp >= 1)) return { ...it, type: it.type === "long" ? "long" : "easy", min: it.type === "long" ? r5(it.min * 0.75) : it.min, swap: "easy", why: "Easy only. Stop if it goes above 3/10 or you start moving differently" };
      return it;
    });
    return { date, rest: day.rest, items, plan, morningDone: !!morning };
  }

  return { planFor, today, summary, status: (sport, date) => sportStatus(P, checkins, sport, date) };
}

// Can the event be reached at the safe pace? Simulates the long session growing by its step, with every third week easier.
export function eventOutlook(person, planner, ev, asOf) {
  const wk = weekOf(asOf);
  const plan = planner.planFor(wk);
  const sw = plan && plan.sports[ev.sport];
  if (!sw || !sw.event) return null;
  const S = SPORTS[ev.sport];
  let long = sw.longBase, idx = plan.idx;
  const weeks = Math.floor(daysBetween(wk, ev.date) / 7) - 1; // last build week is the one before the taper
  let peak = Math.min(long, sw.event.longNeed);
  for (let i = 1; i < weeks; i++) {
    idx++;
    if (idx % 3 !== 2) long += S.longStep;
    if (idx % 3 !== 2) peak = Math.max(peak, Math.min(long, sw.event.longNeed));
  }
  const need = sw.event.longNeed;
  const state = peak >= need ? "on track" : peak >= need * 0.8 ? "tight" : "not safely";
  return { need, peak: r5(peak), weeks, state, raceMin: sw.event.raceMin, pace: sw.event.pace };
}

// ---- words ----
export const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, "0")}` : `${Math.round(m)} min`);
// One planned session in words, the same on the page, for the coach and on the phone.
export function describeItem(it, p) {
  const z = hrZones(p), ftp = +p.ftp;
  const hr = z ? `, heart rate under ${z.easyTop}` : "";
  const t = fmtMin(it.min);
  if (it.type === "event") return `${it.name}: ${it.km} km, about ${t}. Start slower than feels right`;
  if (it.sport === "run") return ({
    easy: `Easy run ${t}. Easy enough to talk${hr}`,
    long: `Long run ${t}, easy${hr}. Walk breaks are fine`,
    strides: `Easy run ${t}, with 6 × 20 s strides near the end: quick but relaxed, walk back between`,
    tempo: `Run ${t}: easy, then 2 × 8 min comfortably hard (RPE 6–7), 3 min easy between`,
  })[it.type] || `Run ${t}`;
  if (it.sport === "ride") return ({
    easy: `Easy ride ${t}${hr}${ftp ? `, under ${Math.round(ftp * 0.75)} W` : ""}`,
    long: `Long easy ride ${t}${hr}${ftp ? `, under ${Math.round(ftp * 0.75)} W` : ""}`,
    intervals: `Ride ${t} with 3 × 8 min hard${ftp ? ` at ${Math.round(ftp * 0.88)}–${Math.round(ftp * 0.94)} W` : " (RPE 7–8)"}, 4 min easy between`,
    race: `Race or hard group ride, ${t}. The week's one hard session`,
  })[it.type] || `Ride ${t}`;
  if (it.sport === "climb") return `Climb ${t}${it.note ? `. ${it.note}` : ""}`;
  return `${SPORTS[it.sport]?.label || it.sport} ${t}`;
}
