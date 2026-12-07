import { makePlanner, eventOutlook, weekOf, addDays, dayIdx, daysBetween, DAY_NAMES, SPORTS, FLAGS, minutesOf, hrZones, enrich, weightSeries, weightTrend, describeItem } from "./shared/plan.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, "0")}` : `${Math.round(m)} min`);
const dLabel = (d) => `${DAY_NAMES[dayIdx(d)]} ${+d.slice(8, 10)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+d.slice(5, 7) - 1]}`;
const S = { state: null, pid: null, data: null, tab: "today", weekOff: 0, open: null, busy: false };
try { S.pid = localStorage.getItem("ts.pid"); S.tab = localStorage.getItem("ts.tab") || "today"; } catch {}

async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { "x-ts": "1", ...(opts.body && typeof opts.body === "string" ? { "content-type": "application/json" } : {}), ...(opts.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `Error ${r.status}`);
  return j;
}
const put = (path, body) => api(path, { method: "PUT", body: JSON.stringify(body) });
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body || {}) });
function toast(t) { const el = $("#toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 3500); }
const P = () => S.data?.person;
const parts = () => ({ training: true, weight: false, food: false, ...(P()?.parts || {}) });
const TAB_PART = { week: "training", log: "training", coach: "training", food: "food" };
const base = () => `api/people/${S.pid}`;
const newId = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const today = () => S.state?.today || new Date().toISOString().slice(0, 10);

async function load() {
  S.state = await api("api/state");
  let chose = false; try { chose = sessionStorage.getItem("ts.chose") === "1"; } catch {}
  const mine = S.state.me && S.state.people.find((p) => p.haUser === S.state.me.id);
  if (mine && !chose) S.pid = mine.id;
  if (!S.state.people.some((p) => p.id === S.pid)) S.pid = S.state.people[0]?.id || null;
  S.data = S.pid ? await api(base()) : null;
  if (S.data) S.data.activities = enrich(S.data.person, S.data.activities);
  render();
}
let pending = false;
function liveUpdate() {
  const a = document.activeElement;
  if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && a.id !== "who") { pending = true; return; }
  load().catch(() => {});
}
document.addEventListener("focusout", () => { if (pending) { pending = false; setTimeout(liveUpdate, 50); } });
try { const es = new EventSource("api/live"); let first = true; es.onmessage = () => { if (first) { first = false; return; } clearTimeout(liveUpdate.t); liveUpdate.t = setTimeout(liveUpdate, 300); }; } catch {}

// ---------- shared bits ----------
function planner() {
  const d = S.data;
  return makePlanner(d.person, d.activities, d.checkins, { events: d.events, adjustments: d.adjustments });
}
const checkinOf = (aid) => S.data.checkins.find((c) => c.activityId === aid);
const describe = (it) => describeItem(it, P());
const chip = (st) => `<span class="chip ${st.status}">${{ green: "OK", amber: "Careful", red: "Stop", unknown: "Check in" }[st.status]}</span>`;

// ---------- header ----------
function renderHeader() {
  const who = $("#who");
  who.innerHTML = (S.state.people || []).map((p) => `<option value="${esc(p.id)}"${p.id === S.pid ? " selected" : ""}>${esc(p.name)}</option>`).join("") + `<option value="__new">+ Add a person</option>`;
  const g = S.data?.garmin;
  $("#sync").innerHTML = !S.data || !parts().training ? "" : !g?.set ? `<span>Garmin not connected</span>` : g.error ? `<span title="${esc(g.error)}">Garmin: problem</span>` : g.lastSync ? `Garmin synced ${esc(ago(g.lastSync))}` : "Garmin: syncing…";
  document.querySelectorAll("#tabs button").forEach((b) => { b.classList.toggle("on", b.dataset.tab === S.tab); b.hidden = !!S.data && !!TAB_PART[b.dataset.tab] && !parts()[TAB_PART[b.dataset.tab]]; });
  document.title = S.data ? `${P().name} · Training` : "Training";
}
function ago(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
}
$("#who").addEventListener("change", (e) => {
  if (e.target.value === "__new") { S.tab = "new"; render(); return; }
  S.pid = e.target.value; try { localStorage.setItem("ts.pid", S.pid); sessionStorage.setItem("ts.chose", "1"); } catch {}
  load();
});
$("#tabs").addEventListener("click", (e) => {
  const t = e.target.closest("button")?.dataset.tab; if (!t) return;
  S.tab = t; S.open = null; try { localStorage.setItem("ts.tab", t); } catch {}
  render(); scrollTo(0, 0);
});

function render() {
  renderHeader();
  const main = $("#main");
  if (S.tab === "new" || !S.state.people.length) { main.innerHTML = newPersonView(); return; }
  if (!S.data) { main.innerHTML = `<p class="muted">Loading…</p>`; return; }
  if (TAB_PART[S.tab] && !parts()[TAB_PART[S.tab]]) S.tab = "today";
  main.innerHTML = ({ today: todayView, week: weekView, log: logView, food: foodView, coach: coachView, settings: settingsView }[S.tab] || todayView)();
  if (S.tab === "coach") { const c = $("#chatEnd"); c && c.scrollIntoView(); }
}

// ---------- new person ----------
function newPersonView() {
  return `<div class="card"><h2>${S.state.people.length ? "Add a person" : "Welcome"}</h2>
  <p class="muted">Everyone has their own profile: what they keep track of, their data and their settings.</p>
  <label>Name <input id="np-name" maxlength="40"></label>
  <label>Pronouns <select id="np-pron"><option value="he">he/him</option><option value="she">she/her</option><option value="they">they/them</option></select></label>
  <p>Keep track of <label class="inline"><input type="checkbox" id="np-training" checked> training</label><label class="inline"><input type="checkbox" id="np-weight"> weight</label> <span class="small muted">You can change this later.</span></p>
  <button class="primary" data-act="np-create">Create</button></div>`;
}

// ---------- check-in forms ----------
function painInputs(prefix, areas, values = {}) {
  if (!areas.length) return "";
  return areas.map((a) => `<div class="painrow"><span>${esc(a.label)}</span><input type="range" min="0" max="10" step="1" value="${+values[a.id] || 0}" data-pain="${esc(a.id)}" data-form="${prefix}" oninput="this.nextElementSibling.textContent=this.value"><b>${+values[a.id] || 0}</b></div>`).join("");
}
function flagInputs(prefix, flags = []) {
  return `<details${flags.length ? " open" : ""}><summary>Any warning signs?</summary>${Object.entries(FLAGS).map(([k, v]) => `<label class="inline"><input type="checkbox" data-flag="${k}" data-form="${prefix}"${flags.includes(k) ? " checked" : ""}> ${v}</label>`).join("")}</details>`;
}
function readForm(prefix) {
  const pain = {}, flags = [];
  document.querySelectorAll(`[data-form="${prefix}"][data-pain]`).forEach((el) => (pain[el.dataset.pain] = +el.value));
  document.querySelectorAll(`[data-form="${prefix}"][data-flag]:checked`).forEach((el) => flags.push(el.dataset.flag));
  const rpe = document.querySelector(`[data-form="${prefix}"].rpe button.on`)?.dataset.v;
  const note = document.querySelector(`textarea[data-form="${prefix}"]`)?.value || "";
  return { pain, flags, rpe: rpe ? +rpe : null, note };
}
function sessionCheckin(a) {
  const c = checkinOf(a.id) || {};
  const areas = (P().areas || []).filter((x) => (x.sports || ["run", "ride"]).includes(a.sport));
  const f = `ci-${a.id}`;
  return `<div class="small muted">How hard did it feel? (1 very easy, 10 all-out)</div>
  <div class="rpe" data-form="${f}">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => `<button data-v="${v}" data-act="rpe"${c.rpe === v ? ' class="on"' : ""}>${v}</button>`).join("")}</div>
  ${areas.length ? `<div class="small muted" style="margin-top:8px">Pain during or after (0 none, 10 worst)</div>${painInputs(f, areas, c.pain)}${flagInputs(f, c.flags)}` : ""}
  <textarea data-form="${f}" placeholder="Anything worth noting">${esc(c.note || "")}</textarea>
  <button class="primary" data-act="save-ci" data-id="${esc(a.id)}">Save</button>`;
}

// ---------- Today ----------
function todayView() {
  const p = P(), d = today(), on = parts();
  const out = [];
  if (!on.training && !on.weight && !on.food) out.push(`<div class="card"><h2>Hello ${esc(p.name)}</h2><p>Nothing is switched on for you yet. Choose what you want to keep track of under <b>Settings</b>.</p><button class="primary" data-act="tab" data-tab="settings">Go to Settings</button></div>`);
  if (on.weight) out.push(weightCard());
  if (on.training) out.push(trainingToday(p, d));
  return out.join("");
}
function weightCard() {
  const p = P(), ws = weightSeries(p, S.data.weights), t = weightTrend(ws, today());
  const recent = ws.filter((w) => w.date >= addDays(today(), -56));
  const ws_ = p.weightSync;
  const src = { garmin: "from Garmin", ha: "from Home Assistant", manual: "typed in" }[p.weight?.source || "manual"];
  return `<div class="card"><h2>Weight</h2>
  ${t.avg7 != null ? `<p><b style="font-size:22px">${t.avg7} kg</b> <span class="muted small">7-day average${t.change28 != null ? `, ${t.change28 >= 0 ? "+" : ""}${t.change28} kg over four weeks` : ""}</span></p>` : `<p class="muted">No weights yet.</p>`}
  ${recent.length >= 2 ? sparkline(recent) : ""}
  <p class="small muted">${esc(src)}${t.last ? `, last ${dLabel(t.last.date)}: ${t.last.kg} kg` : ""}. Weight goes up and down a kilo from day to day; the average is what counts.${ws_?.error ? ` <b class="over">${esc(ws_.error)}</b>` : ""}</p>
  <div class="row"><input type="number" id="w-kg" step="0.1" min="20" max="400" placeholder="kg" style="width:100px"><button data-act="w-add">Add today's</button>${p.weight?.source === "ha" ? `<button data-act="w-sync">Fetch now</button>` : ""}</div></div>`;
}
function sparkline(ws) {
  const W = 700, H = 80, xs = ws.map((w) => w.kg), lo = Math.min(...xs) - 0.3, hi = Math.max(...xs) + 0.3;
  const t0 = ws[0].date, span = Math.max(1, daysBetween(t0, ws[ws.length - 1].date));
  const pts = ws.map((w) => `${(daysBetween(t0, w.date) / span) * W},${H - 6 - ((w.kg - lo) / (hi - lo)) * (H - 12)}`).join(" ");
  return `<svg class="chart" style="height:80px" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline fill="none" stroke="#2d5d8a" stroke-width="1.6" points="${pts}"/></svg>`;
}
function trainingToday(p, d) {
  const pl = planner();
  const out = [];
  if (!p.planStart || !Object.keys(p.sports || {}).length) {
    out.push(`<div class="card"><h2>Set up ${esc(p.name)}'s plan</h2><p>Pick sports, rest days and a starting point under <b>Settings</b>. Add your sore spots there too: the plan only grows when they're quiet.</p><button class="primary" data-act="tab" data-tab="settings">Go to Settings</button></div>`);
  }
  // red flags
  const areas = p.areas || [];
  const sts = areas.map((a) => pl.status(a.sports?.[0] || "run", d).areas.find((x) => x.id === a.id)).filter(Boolean);
  for (const st of sts.filter((s) => s.status === "red")) out.push(`<div class="banner"><b>${esc(st.label)}: stop the sports that load it.</b> ${esc(st.reason)}. Do something that doesn't hurt at all.${st.physio ? " <b>This needs a physio or GP</b>: it's been bad on several days or there's a warning sign." : ""}</div>`);
  // morning check
  const morning = S.data.checkins.find((c) => c.date === d && c.kind === "morning");
  if (areas.length) {
    if (!morning || S.open === "morning") out.push(`<div class="card"><h2>Morning check</h2><p class="small muted">Right now: first steps, stairs, a gentle squat. 0 is nothing, 10 the worst.</p>${painInputs("m", areas, morning?.pain)}${flagInputs("m", morning?.flags)}<textarea data-form="m" placeholder="Note (optional)">${esc(morning?.note || "")}</textarea><button class="primary" data-act="save-morning">Save</button></div>`);
    else out.push(`<div class="card row"><span class="grow">Morning check: ${areas.map((a) => `${esc(a.label)} ${+(morning.pain || {})[a.id] || 0}/10`).join(", ")}</span><button data-act="open" data-v="morning">Change</button></div>`);
  }
  // today's plan
  const t = pl.today(d);
  if (t) {
    const done = S.data.activities.filter((a) => a.date === d);
    out.push(`<div class="card"><h2>Today, ${dLabel(d)}</h2>${t.rest ? `<p><b>Rest day.</b> Nothing planned: this is where you get fitter.</p>` : t.items.length ? t.items.map((it) => `<div class="item"><div class="what">${it.swap === "rest" ? `<s>${esc(describe(it))}</s><br><b>${esc(it.why)}</b>` : `${esc(describe(it))}${it.why ? `<br><span class="tag">${esc(it.why)}</span>` : ""}`}</div></div>`).join("") : `<p>Nothing planned. Free day: rest or something easy you enjoy.</p>`}
    ${done.length ? `<h3>Done today</h3>${done.map(actLine).join("")}` : ""}</div>`);
  }
  // adjustments to decide
  for (const adj of S.data.adjustments.filter((a) => a.status === "proposed")) out.push(adjCard(adj));
  // pending check-ins
  const todo = S.data.activities.filter((a) => a.date >= addDays(d, -7) && !checkinOf(a.id)).sort((a, b) => (a.date < b.date ? 1 : -1));
  if (todo.length) out.push(`<div class="card"><h2>How did these go?</h2><p class="small muted">Check-ins are what let the plan grow.</p>${todo.map((a) => `<div class="item"><div class="what">${actTitle(a)}${S.open === a.id ? sessionCheckin(a) : ` <button data-act="open" data-v="${esc(a.id)}">Check in</button>`}</div></div>`).join("")}</div>`);
  // sore spots
  if (sts.length) out.push(`<div class="card"><h2>Sore spots</h2>${sts.map((s) => `<div class="item"><div class="what">${chip(s)} <b>${esc(s.label)}</b><br><span class="small muted">${esc(s.reason)}</span></div></div>`).join("")}</div>`);
  // events
  for (const ev of S.data.events.filter((e) => e.date >= d)) {
    const o = eventOutlook(p, pl, ev, d);
    out.push(`<div class="card"><h2>${esc(ev.name)} · ${esc(ev.km ?? "")} km</h2><p>${dLabel(ev.date)}, in ${Math.round(daysBetween(d, ev.date) / 7)} weeks.</p>${o ? `<p>At the safe pace your long ${ev.sport === "run" ? "run" : "ride"} reaches about <b>${fmt(o.peak)}</b>; the event wants around <b>${fmt(o.need)}</b> (est. finish ${fmt(o.raceMin)}). <b>${o.state === "on track" ? "On track." : o.state === "tight" ? "Tight: fine with walk breaks." : "Not reachable safely: plan to run-walk it, or pick a later or shorter event."}</b></p>` : `<p class="muted">Set the plan up for ${ev.sport === "run" ? "running" : "riding"} to see if it's reachable.</p>`}</div>`);
  }
  const rv = S.data.coach?.review;
  if (rv) out.push(`<div class="card"><h2>Coach's review</h2><div class="msg assistant">${esc(rv.text)}</div><p class="small muted">${esc(ago(new Date(rv.at).toISOString()))}</p></div>`);
  return out.join("");
}
function adjCard(adj) {
  return `<div class="card"><h2>Coach suggests: ${adj.factor >= 1 ? "hold" : `ease to ${Math.round(adj.factor * 100)}%`}</h2><p>${esc(adj.note)}</p><p class="small muted">Week of ${dLabel(adj.week)}${adj.sport ? `, ${SPORTS[adj.sport].label.toLowerCase()} only` : ", all sports"}</p><div class="row"><button class="primary" data-act="adj" data-id="${esc(adj.id)}" data-v="accepted">Accept</button><button data-act="adj" data-id="${esc(adj.id)}" data-v="rejected">Reject</button></div></div>`;
}
function actTitle(a) {
  const extra = [a.km ? `${a.km} km` : "", a.avgHr ? `HR ${a.avgHr}` : "", a.np ? `NP ${a.np} W` : a.avgPower ? `${a.avgPower} W` : "", a.hardMin ? `${a.hardMin} min hard` : ""].filter(Boolean).join(" · ");
  return `<b>${esc(SPORTS[a.sport]?.label || a.sport)}${a.kind === "race" ? " race" : ""}</b> ${dLabel(a.date)} · ${fmt(minutesOf(a))}${extra ? ` · <span class="small">${esc(extra)}</span>` : ""}${a.name ? `<br><span class="tag">${esc(a.name)}</span>` : ""}`;
}
function actLine(a) { return `<div class="item"><div class="what">${actTitle(a)}</div><button data-act="show" data-id="${esc(a.id)}">Open</button></div>`; }

// ---------- Week ----------
function weekView() {
  const pl = planner(), wk = addDays(weekOf(today()), 7 * S.weekOff), plan = pl.planFor(wk), sum = pl.summary(wk);
  const out = [`<div class="card"><div class="row"><button data-act="wk" data-v="-1">‹</button><h2 class="grow" style="text-align:center;margin:0">Week of ${dLabel(wk)}${S.weekOff === 0 ? " (this week)" : S.weekOff === 1 ? " (next, provisional)" : ""}</h2><button data-act="wk" data-v="1">›</button></div></div>`];
  if (!plan) out.push(`<div class="card"><p>No plan for this week${P().planStart ? ": it's before the start date" : ". Set a start date under Settings"}.</p></div>`);
  const days = plan ? plan.days : Array.from({ length: 7 }, (_, i) => ({ day: i, date: addDays(wk, i), items: [], rest: false }));
  out.push(`<div class="card">${days.map((d) => {
    const done = S.data.activities.filter((a) => a.date === d.date);
    return `<div class="day${d.date === today() ? " today" : ""}"><div class="d">${DAY_NAMES[d.day]}<br><span class="small muted">${+d.date.slice(8)}</span></div><div>${d.rest ? `<span class="muted">Rest</span>` : ""}${d.items.map((it) => `<div class="plan">${esc(describe(it))}</div>`).join("")}${done.map((a) => `<div class="done" data-act="show" data-id="${esc(a.id)}" style="cursor:pointer">✓ ${esc(SPORTS[a.sport]?.label || a.sport)} ${fmt(minutesOf(a))}${a.hardMin >= 8 ? " (hard)" : ""}</div>`).join("")}${!d.rest && !d.items.length && !done.length ? `<span class="muted small">Free</span>` : ""}</div></div>`;
  }).join("")}</div>`);
  if (plan) {
    out.push(`<div class="card"><h2>Totals and why</h2><table><tr><th></th><th>Planned</th><th>Done</th></tr>${Object.values(plan.sports).map((s) => `<tr><td>${esc(SPORTS[s.sport].label)}</td><td>${fmt(s.target)}${s.long ? ` (long ${fmt(s.long)})` : ""}</td><td class="${(sum.mins[s.sport] || 0) > s.target * 1.15 ? "over" : ""}">${fmt(sum.mins[s.sport] || 0)}</td></tr>`).join("")}<tr><td>Hard sessions</td><td>${plan.hard ? 1 : 0}</td><td class="${sum.hard > 1 ? "over" : ""}">${sum.hard}</td></tr></table>
    ${Object.values(plan.sports).map((s) => `<p class="small"><b>${esc(SPORTS[s.sport].label)}:</b> ${esc(s.notes.join(". ") || "Steady")}.</p>`).join("")}${plan.notes.map((n) => `<p class="small">${esc(n)}.</p>`).join("")}
    ${Object.entries(sum.mins).some(([k, v]) => plan.sports[k] && v > plan.sports[k].target * 1.15) ? `<p class="small over">More than planned doesn't count towards next week's growth.</p>` : ""}</div>`);
  }
  return out.join("");
}

// ---------- Log ----------
function logView() {
  const acts = [...S.data.activities].sort((a, b) => (a.date + (a.start || "") < b.date + (b.start || "") ? 1 : -1));
  if (S.open && S.open.startsWith("act:")) return activityDetail(S.data.activities.find((a) => a.id === S.open.slice(4)));
  return `<div class="card"><h2>Add a session</h2><p class="small muted">Garmin sessions come in by themselves. Add climbing or anything without a recording here, or drop in a .fit, .gpx or .tcx file.</p>
  <div class="row"><input type="date" id="m-date" value="${today()}"><select id="m-sport">${Object.entries(SPORTS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("")}</select><input type="number" id="m-min" placeholder="min" min="1" max="1440"><label class="inline"><input type="checkbox" id="m-race"> race</label><button class="primary" data-act="add-manual">Add</button></div>
  <div class="row" style="margin-top:8px"><input type="file" id="m-file" accept=".fit,.gpx,.tcx,.zip"><button data-act="upload">Upload file</button></div></div>
  <div class="card"><h2>Sessions</h2>${acts.length ? acts.slice(0, 200).map(actLine).join("") : `<p class="muted">Nothing yet.</p>`}</div>`;
}
function activityDetail(a) {
  if (!a) return `<p>Not found.</p>`;
  const pr = a.profile;
  return `<div class="card"><button data-act="back">‹ Back</button><h2 style="margin-top:8px">${actTitle(a)}</h2>
  ${pr ? chart(pr) : ""}
  <table>${[["Moving", fmt(minutesOf(a))], ["Distance", a.km ? `${a.km} km` : ""], ["Climbing", a.elevGain != null ? `${a.elevGain} m` : ""], ["Heart rate", a.avgHr ? `avg ${a.avgHr}, max ${a.maxHr}` : ""], ["Power", a.avgPower ? `avg ${a.avgPower} W${a.np ? `, NP ${a.np} W` : ""}` : ""], ["Best 5 / 20 min", a.best?.p5 ? `${a.best.p5} / ${a.best.p20 || "–"} W` : ""], ["Hard zone", a.hardMin != null ? `${a.hardMin} min` : ""], ["Source", a.source]].filter((r) => r[1]).map((r) => `<tr><td>${r[0]}</td><td>${esc(r[1])}</td></tr>`).join("")}</table>
  <label class="inline" style="margin-top:8px"><input type="checkbox" data-act="race" data-id="${esc(a.id)}"${a.kind === "race" ? " checked" : ""}> This was a race</label></div>
  <div class="card"><h2>Check-in</h2>${sessionCheckin(a)}</div>
  <div class="card"><button class="danger" data-act="del-act" data-id="${esc(a.id)}">Delete this session</button></div>`;
}
function chart(pr) {
  const W = 700, H = 140, n = pr.t.length; if (n < 2) return "";
  const line = (arr, color) => {
    const v = arr.filter((x) => x != null); if (!v.length) return "";
    const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
    const pts = arr.map((x, i) => (x == null ? null : `${(i / (n - 1)) * W},${H - 8 - ((x - lo) / span) * (H - 16)}`)).filter(Boolean).join(" ");
    return `<polyline fill="none" stroke="${color}" stroke-width="1.6" points="${pts}"/>`;
  };
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${pr.p ? line(pr.p, "#8fb6dd") : ""}${pr.h ? line(pr.h, "#b3261e") : ""}</svg><p class="small muted">${pr.h ? '<span style="color:#b3261e">heart rate</span>' : ""}${pr.p ? ' · <span style="color:#2d5d8a">power</span>' : ""} over ${fmt(pr.t[n - 1])}</p>`;
}

// ---------- Coach ----------
function coachView() {
  const turns = S.data.coach?.chat?.turns || [];
  const on = S.state.coach.ready;
  return `${S.data.adjustments.filter((a) => a.status === "proposed").map(adjCard).join("")}
  <div class="card"><div class="row"><h2 class="grow">Coach</h2><button data-act="review"${on ? "" : " disabled"}>Weekly review</button>${turns.length ? `<button data-act="clear-chat">Clear</button>` : ""}</div>
  ${on ? `<p class="small muted">${esc(S.state.coach.providers.find((x) => x.id === S.state.coach.provider)?.label || "")} · ${esc(S.state.coach.model)}</p>` : `<p>Choose a model under Settings (Mistral, Claude or a local Ollama model) to talk to the coach. The plan works without it.</p>`}
  <p class="small muted">The coach explains the plan and can suggest holding or easing off. It can't add load: that's the rules' job.</p>
  ${turns.map((t) => `<div class="msg ${t.role}">${esc(t.content)}</div>`).join("")}<div id="chatEnd"></div>
  <textarea id="chat-in" placeholder="Ask about today, a niggle, the week…"${on ? "" : " disabled"}></textarea>
  <button class="primary" data-act="send"${on && !S.busy ? "" : " disabled"}>${S.busy ? "Thinking…" : "Send"}</button></div>`;
}

// ---------- Settings ----------
function settingsView() {
  const p = P(), sp = p.sports || {}, g = S.data.garmin || {}, c = S.state.coach;
  const dayBoxes = (name, sel) => `<span class="days">${DAY_NAMES.map((d, i) => `<label><input type="checkbox" data-days="${name}" value="${i}"${(sel || []).includes(i) ? " checked" : ""}>${d}</label>`).join("")}</span>`;
  const daySel = (id, v) => `<select id="${id}">${DAY_NAMES.map((d, i) => `<option value="${i}"${+v === i ? " selected" : ""}>${d}</option>`).join("")}</select>`;
  const endur = (s, def) => {
    const c = sp[s] || {};
    return `<div class="card"><label class="inline"><input type="checkbox" id="s-${s}-on"${sp[s]?.on ? " checked" : ""}> <b>${SPORTS[s].label}</b></label>
    <div>Days ${dayBoxes(s, c.days || def.days)}</div>
    <label>Long ${s === "run" ? "run" : "ride"} on ${daySel(`s-${s}-long`, c.longDay ?? def.longDay)}</label>
    <label>Start at <input type="number" id="s-${s}-start" value="${c.startMin ?? def.start}" min="0"> min a week <span class="small muted">(what you can do now without pain, not what you'd like)</span></label>
    <label>Never more than <input type="number" id="s-${s}-cap" value="${c.capMin ?? def.cap}" min="0"> min a week</label></div>`;
  };
  const on = parts(), me = S.state.me, haS = S.state.ha || {};
  const trainingCards = `<div class="card"><h2>Heart rate and power</h2>
  <div class="row"><label>Max HR <input type="number" id="p-hrMax" value="${esc(p.hrMax ?? "")}"></label><label>Resting HR <input type="number" id="p-hrRest" value="${esc(p.hrRest ?? "")}"></label><label>FTP (W) <input type="number" id="p-ftp" value="${esc(p.ftp ?? "")}"></label></div>
  ${hrZones(p) ? `<p class="small muted">Easy is under ${hrZones(p).easyTop} bpm; hard starts at ${hrZones(p).hardFrom}.</p>` : `<p class="small muted">With max and resting heart rate filled in, the app can tell easy from hard.</p>`}</div>

  <div class="card"><h2>The plan</h2>
  <label>Start the plan from <input type="date" id="p-start" value="${esc(p.planStart || "")}"> <span class="small muted">Weeks count from here; every third week is easier. Set a new date to restart from a new starting point.</span></label>
  <div>Full rest days ${dayBoxes("rest", p.restDays || [3])}</div>
  <label>One hard session a week: <select id="p-hard-sport"><option value="">none</option><option value="run"${p.hard?.sport === "run" ? " selected" : ""}>running</option><option value="ride"${p.hard?.sport === "ride" ? " selected" : ""}>riding</option></select> on ${daySel("p-hard-day", p.hard?.day ?? 4)}
  as <select id="p-hard-type">${[["", "default"], ["strides", "strides (run)"], ["tempo", "tempo (run)"], ["intervals", "intervals (ride)"], ["race", "race (ride)"]].map(([v, l]) => `<option value="${v}"${(p.hard?.type || "") === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
  <p class="small muted">It only happens when nothing's sore, it isn't the easier week and last week wasn't already hard twice.</p></div>
  ${endur("run", { days: [1, 3, 5], longDay: 5, start: 90, cap: 300 })}
  ${endur("ride", { days: [1, 2, 4, 5, 6], longDay: 5, start: 180, cap: 600 })}
  <div class="card"><label class="inline"><input type="checkbox" id="s-climb-on"${sp.climb?.on ? " checked" : ""}> <b>Climbing</b></label>
  <div>Days ${dayBoxes("climb", sp.climb?.days || [1, 2])}</div>
  <label>Up to <input type="number" id="s-climb-n" value="${sp.climb?.sessions ?? 2}" min="0" max="7"> sessions of <input type="number" id="s-climb-min" value="${sp.climb?.sessionMin ?? 75}"> min</label></div>
  <div class="card"><h2>Sore spots <span class="muted small">(optional)</span></h2><p class="small muted">Only if something hurts or has hurt. You then rate it in a short morning check and after sessions, and a sport only grows when its sore spots have been quiet for two weeks.</p>
  ${(p.areas || []).map((a, i) => `<div class="item"><div class="what"><input data-area="${i}" data-k="label" value="${esc(a.label)}" maxlength="40"> since <input type="date" data-area="${i}" data-k="since" value="${esc(a.since || "")}"><br>Loaded by ${["run", "ride", "climb"].map((s) => `<label class="inline"><input type="checkbox" data-area="${i}" data-k="sport" value="${s}"${(a.sports || []).includes(s) ? " checked" : ""}> ${SPORTS[s].label.toLowerCase()}</label>`).join("")}<br><input data-area="${i}" data-k="note" value="${esc(a.note || "")}" placeholder="What makes it worse, what the physio said…" style="width:100%"></div><button data-act="del-area" data-v="${i}">Remove</button></div>`).join("")}
  <button data-act="add-area">+ Add a sore spot</button></div>`;
  const wsrc = S.wSourceDraft ?? p.weight?.source ?? "manual";
  const weightCardSettings = `<div class="card"><h2>Weight</h2>
  <label>Where it comes from <select id="w-source">${[["manual", "typed in here"], ["ha", "a Home Assistant sensor"], ["garmin", "Garmin"]].map(([v, l]) => `<option value="${v}"${wsrc === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
  <div id="w-ha"${wsrc === "ha" ? "" : " hidden"}>${haS.ready ? `<label>Sensor <select id="w-entity">${p.weight?.entity ? `<option value="${esc(p.weight.entity)}">${esc(p.weight.entity)}</option>` : `<option value="">choose…</option>`}${(S.weightEntities || []).filter((e) => e.entity !== p.weight?.entity).map((e) => `<option value="${esc(e.entity)}">${esc(e.name)} (${esc(e.state)} ${esc(e.unit)})</option>`).join("")}</select> <button data-act="w-find">Find weight sensors</button></label>` : `<p class="small">Connect Home Assistant below first.</p>`}</div>
  <p class="small muted">Weights you type in always count, whatever the source.</p></div>`;
  return `<div class="card"><h2>${esc(p.name)}</h2>
  <label>Name <input id="p-name" value="${esc(p.name)}" maxlength="40"></label>
  <label>Pronouns <select id="p-pron">${[["he", "he/him"], ["she", "she/her"], ["they", "they/them"]].map(([v, l]) => `<option value="${v}"${p.pronoun === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
  ${me ? `<p class="small">${p.haUser === me.id ? `Opens by default for <b>${esc(me.name)}</b> in Home Assistant. <button data-act="ha-me" data-v="">Unlink</button>` : `<button data-act="ha-me" data-v="${esc(me.id)}">This is me (${esc(me.name)})</button> <span class="muted">opens this profile by default when you're logged in to Home Assistant</span>`}</p>` : ""}
  <h3>Keep track of</h3>
  <label class="inline"><input type="checkbox" data-act="part" value="training"${on.training ? " checked" : ""}> Training</label>
  <label class="inline"><input type="checkbox" data-act="part" value="weight"${on.weight ? " checked" : ""}> Weight</label>
  <label class="inline"><input type="checkbox" data-act="part" value="food"${on.food ? " checked" : ""}> Food <span class="muted small">(meal photos; recognising what's in them comes next)</span></label>
  <label>About you, for the coach <textarea id="p-about" placeholder="Background, what you're aiming for, anything that matters">${esc(p.about || "")}</textarea></label></div>
  ${on.training ? trainingCards : ""}
  ${on.weight ? weightCardSettings : ""}
  <button class="primary" data-act="save-person" style="margin-bottom:12px">Save ${esc(p.name)}'s settings</button>
  ${phoneCard()}
  ${on.training ? `
  <div class="card"><h2>Events</h2>${S.data.events.map((e) => `<div class="item"><div class="what">${esc(e.name)}, ${esc(e.sport)} ${esc(e.km ?? "")} km, ${dLabel(e.date)}</div><button data-act="del-ev" data-id="${esc(e.id)}">Remove</button></div>`).join("")}
  <div class="row"><input id="ev-name" placeholder="Name"><input type="date" id="ev-date"><select id="ev-sport"><option value="run">run</option><option value="ride">ride</option></select><input type="number" id="ev-km" placeholder="km"><button data-act="add-ev">Add</button></div>
  <p class="small muted">An event caps and tapers the build. It doesn't make it grow faster.</p></div>
  <div class="card"><h2>Garmin</h2><p class="small">In Garmin Connect on the web: <b>Settings → Personal API Key → Create Key</b>. Paste it here. New sessions then come in every 30 minutes.</p>
  <p>${g.set ? `Key saved (${esc(g.hint)}).${g.lastSync ? ` Last sync ${esc(ago(g.lastSync))}.` : ""}${g.error ? `<br><b class="over">${esc(g.error)}</b>` : ""}` : "Not connected."}</p>
  <div class="row"><input id="g-key" type="password" placeholder="Garmin personal API key" autocomplete="off" class="grow"><button class="primary" data-act="g-key">Save key</button>${g.set ? `<button data-act="g-sync">Sync now</button><button data-act="g-clear">Remove</button>` : ""}</div></div>` : ""}

  <h3 style="margin-top:20px">For everyone</h3>
  ${haS.addon ? "" : `<div class="card"><h2>Home Assistant</h2><p class="small">To read sensors such as a scale: the address of your Home Assistant and a long-lived access token (your profile in Home Assistant → Security → Long-lived access tokens). Installed as a Home Assistant app, this connects by itself.</p>
  <p>${haS.set ? `Connected to ${esc(haS.url)} (token ${esc(haS.hint)}).` : "Not connected."}</p>
  <div class="row"><input id="ha-url" placeholder="http://homeassistant.local:8123" value="${esc(haS.url || "")}" class="grow"><input id="ha-token" type="password" placeholder="${haS.set ? "Leave empty to keep the token" : "Access token"}" autocomplete="off" class="grow"><button class="primary" data-act="ha-save">Save</button></div></div>`}
  <div class="card"><h2>Coach</h2>${coachSettings(c)}</div>

  ${on.training ? `<div class="card"><h2>Bring over old data</h2><p class="small">An export from the earlier training page (Data → Export). Sessions, how they felt, notes and future goals come over. Pain ratings start fresh.</p>
  <div class="row"><input type="file" id="imp-file" accept=".json"><button data-act="import">Import into ${esc(p.name)}</button></div><div id="imp-choose"></div></div>` : ""}
  <div class="card"><div class="row"><a class="btn" href="api/export" download="trainingsched-export.json">Export everything</a><span class="grow"></span><button class="danger" data-act="del-person">Delete ${esc(p.name)}</button></div></div>`;
}
function phoneCard() {
  const p = P(), devs = S.data.devices || [], urls = S.data.phoneUrls || [];
  const guess = urls.length ? urls.join("\n") : (S.state.ha?.addon && location.hostname ? `http://${location.hostname}:8095` : "");
  return `<div class="card"><h2>Phone app</h2>
  <p class="small">The Android app takes meal photos with one tap and shows ${esc(p.name)}'s plan. It keeps both on the phone, and talks to this server when it can reach one of these addresses (first one first). ${S.state.ha?.addon ? "As a Home Assistant app, port 8095 on the Home Assistant machine is the phone's way in." : "Behind a proxy with a login, let <code>/api/phone/*</code> through without it."}</p>
  <label>Addresses for all phones, one per line <textarea id="ph-urls" rows="2" placeholder="http://192.168.1.10:8095">${esc(guess)}</textarea></label>
  <button data-act="ph-urls">Save addresses</button>
  ${devs.length ? `<h3>${esc(p.name)}'s phones</h3>${devs.map((d) => `<div class="item"><div class="what">${esc(d.name)}<br><span class="small muted">paired ${esc(d.createdAt.slice(0, 10))}${d.lastSeen ? `, last seen ${esc(ago(d.lastSeen))}` : ", not seen yet"}</span></div><button data-act="ph-del" data-id="${esc(d.id)}">Remove</button></div>`).join("")}` : ""}
  ${S.pairing ? `<div id="ph-qr" style="text-align:center;margin:10px 0">${qrSvg(S.pairing.link)}</div><p class="small">Scan this with the phone's camera to open the app, or copy the link into the app. It's shown once.</p><div class="row"><input id="ph-link" value="${esc(S.pairing.link)}" readonly class="grow"><button data-act="ph-copy">Copy</button><button data-act="ph-done">Done</button></div>`
    : `<div class="row" style="margin-top:8px"><input id="ph-name" placeholder="Phone name, e.g. Pixel" maxlength="40"><button class="primary" data-act="ph-pair"${urls.length ? "" : " disabled title=\"Save an address first\""}>Pair a phone</button></div>`}</div>`;
}
function qrSvg(text) {
  if (typeof qrcode !== "function") return `<p class="small muted">QR code unavailable; copy the link instead.</p>`;
  const q = qrcode(0, "M"); q.addData(text); q.make();
  const n = q.getModuleCount(), m = 4, cell = 6, size = (n + 2 * m) * cell;
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${(c + m) * cell},${(r + m) * cell}h${cell}v${cell}h-${cell}z`;
  return `<svg viewBox="0 0 ${size} ${size}" width="240" height="240" style="background:#fff;border-radius:8px" role="img" aria-label="Pairing QR code"><path d="${d}" fill="#000"/></svg>`;
}

// ---------- Food ----------
function foodView() {
  const photos = [...(S.data.photos || [])].sort((a, b) => (a.takenAt < b.takenAt ? 1 : -1));
  const byDay = {};
  for (const ph of photos) (byDay[ph.date] ||= []).push(ph);
  const days = Object.keys(byDay);
  return `<div class="card"><h2>Meals</h2><p class="small muted">Photos from the phone app land here. Recognising what's in them, matched against your Picnic products, is the next step.</p>
  ${(S.data.devices || []).length ? "" : `<p>No phone paired yet: <button data-act="tab" data-tab="settings">pair one under Settings</button></p>`}</div>
  ${days.length ? days.map((d) => `<div class="card"><h2>${dLabel(d)}</h2><div class="row">${byDay[d].map((ph) => `<figure style="margin:0;width:150px"><img src="${base()}/photos/${encodeURIComponent(ph.id)}.jpg" alt="Meal at ${esc(ph.time)}" loading="lazy" style="width:150px;height:150px;object-fit:cover;border-radius:8px;display:block"><figcaption class="small row"><span class="grow">${esc(ph.time)}</span><button data-act="photo-del" data-id="${esc(ph.id)}">Delete</button></figcaption></figure>`).join("")}</div></div>`).join("") : `<div class="card"><p class="muted">No meal photos yet.</p></div>`}`;
}

function coachSettings(c) {
  const sel = S.coachDraft ?? c.provider ?? "";
  const pv = c.providers.find((x) => x.id === sel);
  return `<label>Model provider <select id="c-prov" data-act="c-prov"><option value="">none (no coach)</option>${c.providers.map((x) => `<option value="${x.id}"${x.id === sel ? " selected" : ""}>${esc(x.label)}</option>`).join("")}</select></label>
  ${!pv ? `<p class="small muted">The plan works without a coach.</p>` : `
  ${pv.needsKey ? `<p class="small">API key from ${esc(pv.keyHelp)}. ${pv.keySet ? `<b>Key saved.</b>` : "No key yet."} Kept on the server, never sent to the page.</p>
  <input id="c-key" type="password" placeholder="${pv.keySet ? "Leave empty to keep the saved key" : "API key"}" autocomplete="off" style="width:100%">` : `<p class="small">Ollama runs models on your own machine: nothing leaves the house. It needs a model that can use tools (for example qwen3 or llama3.1) to make suggestions. Small models are noticeably weaker coaches.</p>
  <label>Ollama address <input id="c-base" value="${esc(pv.base)}" style="width:100%"></label>`}
  <label>Model <input id="c-model" value="${esc(pv.model)}" list="c-models" placeholder="${pv.id === "ollama" ? "e.g. qwen3:8b" : ""}"><datalist id="c-models">${(S.models || []).map((m) => `<option value="${esc(m)}">`).join("")}</datalist> <button data-act="c-models">List models</button></label>
  <div class="row"><button class="primary" data-act="c-save">Save</button><button data-act="c-test">Test</button></div><div id="c-out" class="small"></div>`}`;
}
const coachDraft = () => ({ provider: $("#c-prov").value, model: $("#c-model")?.value || undefined, key: $("#c-key")?.value || undefined, base: $("#c-base")?.value || undefined });
function readSettings() {
  const v = (id) => $(id)?.value;
  const out = { name: v("#p-name"), pronoun: v("#p-pron"), about: v("#p-about") };
  if ($("#w-source")) out.weight = { source: v("#w-source"), entity: v("#w-entity") || P().weight?.entity || null };
  if (!$("#s-run-on")) return out;
  const days = (name) => [...document.querySelectorAll(`[data-days="${name}"]:checked`)].map((e) => +e.value);
  const sports = {};
  for (const s of ["run", "ride"]) if ($(`#s-${s}-on`).checked || (P().sports || {})[s]) sports[s] = { on: $(`#s-${s}-on`).checked, days: days(s), longDay: +v(`#s-${s}-long`), startMin: +v(`#s-${s}-start`), capMin: +v(`#s-${s}-cap`) };
  if ($("#s-climb-on").checked || (P().sports || {}).climb) sports.climb = { on: $("#s-climb-on").checked, days: days("climb"), sessions: +v("#s-climb-n"), sessionMin: +v("#s-climb-min") };
  const areas = (P().areas || []).map((a, i) => ({
    id: a.id, label: document.querySelector(`[data-area="${i}"][data-k="label"]`).value, since: document.querySelector(`[data-area="${i}"][data-k="since"]`).value || null,
    note: document.querySelector(`[data-area="${i}"][data-k="note"]`).value,
    sports: [...document.querySelectorAll(`[data-area="${i}"][data-k="sport"]:checked`)].map((e) => e.value),
  }));
  const hs = v("#p-hard-sport");
  return {
    ...out, hrMax: v("#p-hrMax"), hrRest: v("#p-hrRest"), ftp: v("#p-ftp"),
    planStart: v("#p-start") || null, restDays: days("rest"), hard: hs ? { sport: hs, day: +v("#p-hard-day"), type: v("#p-hard-type") || null } : null, sports, areas,
  };
}

// ---------- actions ----------
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-act]"); if (!el) return;
  const act = el.dataset.act;
  if (el.tagName === "INPUT" && el.type === "checkbox" && act !== "race" && act !== "part") return;
  try {
    switch (act) {
      case "tab": S.tab = el.dataset.tab; render(); break;
      case "open": S.open = S.open === el.dataset.v ? null : el.dataset.v; render(); break;
      case "show": S.tab = "log"; S.open = `act:${el.dataset.id}`; render(); scrollTo(0, 0); break;
      case "back": S.open = null; render(); break;
      case "wk": S.weekOff += +el.dataset.v; render(); break;
      case "rpe": { const wrap = el.parentElement; wrap.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === el && !b.classList.contains("on"))); break; }
      case "np-create": {
        const name = $("#np-name").value.trim(); if (!name) return toast("Give the profile a name");
        const r = await post("api/people", { name, pronoun: $("#np-pron").value, parts: { training: $("#np-training").checked, weight: $("#np-weight").checked } });
        S.pid = r.id; S.tab = "settings"; try { localStorage.setItem("ts.pid", S.pid); sessionStorage.setItem("ts.chose", "1"); } catch {}
        await load(); break;
      }
      case "save-morning": {
        const f = readForm("m"), prev = S.data.checkins.find((c) => c.date === today() && c.kind === "morning");
        await put(`${base()}/checkins/${prev?.id || `m-${today()}`}`, { date: today(), kind: "morning", ...f });
        S.open = null; toast("Saved"); await load(); break;
      }
      case "save-ci": {
        const a = S.data.activities.find((x) => x.id === el.dataset.id), f = readForm(`ci-${a.id}`);
        await put(`${base()}/checkins/c-${a.id}`, { date: a.date, kind: "session", activityId: a.id, ...f });
        if (S.tab === "today") S.open = null; toast("Saved"); await load(); break;
      }
      case "adj": await put(`${base()}/adjustments/${el.dataset.id}`, { ...S.data.adjustments.find((a) => a.id === el.dataset.id), status: el.dataset.v }); await load(); break;
      case "race": await put(`${base()}/activities/${el.dataset.id}`, { kind: el.checked ? "race" : null }); await load(); break;
      case "del-act": if (!confirmTwice(el, "Tap again to delete")) return; await api(`${base()}/activities/${el.dataset.id}`, { method: "DELETE" }); await api(`${base()}/checkins/c-${el.dataset.id}`, { method: "DELETE" }); S.open = null; await load(); break;
      case "add-manual": {
        const min = +$("#m-min").value; if (!min) return toast("How many minutes?");
        const id = newId("m");
        await put(`${base()}/activities/${id}`, { source: "manual", date: $("#m-date").value, sport: $("#m-sport").value, durationS: min * 60, movingS: min * 60, kind: $("#m-race").checked ? "race" : null });
        S.tab = "today"; S.open = id; toast("Added. How did it go?"); await load(); break;
      }
      case "upload": {
        const f = $("#m-file").files[0]; if (!f) return toast("Choose a file first");
        const r = await fetch(`${base()}/upload?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f, headers: { "x-ts": "1" } });
        const j = await r.json(); if (!r.ok) throw new Error(j.message);
        S.open = `act:${j.id}`; toast("Uploaded"); await load(); break;
      }
      case "send": {
        const msg = $("#chat-in").value.trim(); if (!msg) return;
        S.busy = true; S.data.coach.chat = { turns: [...(S.data.coach.chat?.turns || []), { role: "user", content: msg }] }; render();
        try { const r = await post(`${base()}/coach/chat`, { message: msg }); if (r.noTools) toast("This model can't make suggestions, only answer"); } finally { S.busy = false; }
        await load(); break;
      }
      case "review": el.disabled = true; el.textContent = "Writing…"; await post(`${base()}/coach/review`); S.tab = "today"; await load(); break;
      case "clear-chat": await api(`${base()}/coach/chat`, { method: "DELETE" }); await load(); break;
      case "add-area": { const s = readSettings(); s.areas.push({ label: "", sports: ["run", "ride"], since: today() }); await put(base(), s); await load(); break; }
      case "del-area": { const s = readSettings(); s.areas.splice(+el.dataset.v, 1); await put(base(), s); await load(); break; }
      case "save-person": await put(base(), readSettings()); S.wSourceDraft = null; toast("Saved"); await load(); break;
      case "part": { const next = { ...parts(), [el.value]: el.checked }; await put(base(), { ...readSettings(), parts: next }); await load(); break; }
      case "ha-me": await put(base(), { haUser: el.dataset.v || null }); await load(); break;
      case "ha-save": { el.disabled = true; try { await put("api/ha/settings", { url: $("#ha-url").value, token: $("#ha-token").value || undefined }); toast("Connected to Home Assistant"); } finally { el.disabled = false; } await load(); break; }
      case "w-find": { const r = await api("api/ha/weight-entities"); S.weightEntities = r.entities; render(); toast(r.entities.length ? `${r.entities.length} weight sensor${r.entities.length === 1 ? "" : "s"} found` : "No weight sensors found"); break; }
      case "w-add": {
        const kg = +$("#w-kg").value; if (!kg) return toast("Type a weight in kg");
        await put(`${base()}/weights/m-${today()}`, { date: today(), kg }); toast("Saved"); await load(); break;
      }
      case "ph-urls": await put("api/phone-settings", { urls: $("#ph-urls").value.split(/[\s,]+/).filter(Boolean) }); toast("Saved"); await load(); break;
      case "ph-pair": { const r = await post(`${base()}/devices`, { name: $("#ph-name").value }); S.pairing = r; await load(); break; }
      case "ph-copy": { try { await navigator.clipboard.writeText($("#ph-link").value); toast("Copied"); } catch { $("#ph-link").select(); toast("Select and copy the link"); } break; }
      case "ph-done": S.pairing = null; render(); break;
      case "ph-del": if (!confirmTwice(el, "Tap again to unpair")) return; await api(`${base()}/devices/${el.dataset.id}`, { method: "DELETE" }); await load(); break;
      case "photo-del": if (!confirmTwice(el, "Again")) return; await api(`${base()}/photos/${el.dataset.id}`, { method: "DELETE" }); await load(); break;
      case "w-sync": { const r = await post(`${base()}/weight/sync`); toast(`${r.added} day${r.added === 1 ? "" : "s"} from Home Assistant`); await load(); break; }
      case "add-ev": {
        await put(`${base()}/events/${newId("e")}`, { name: $("#ev-name").value, date: $("#ev-date").value, sport: $("#ev-sport").value, km: $("#ev-km").value });
        await load(); break;
      }
      case "del-ev": await api(`${base()}/events/${el.dataset.id}`, { method: "DELETE" }); await load(); break;
      case "g-key": { el.disabled = true; try { await put(`${base()}/garmin/key`, { key: $("#g-key").value }); toast("Garmin connected: first sync running"); } finally { el.disabled = false; } await load(); break; }
      case "g-sync": { el.disabled = true; el.textContent = "Syncing…"; const r = await post(`${base()}/garmin/sync`); toast(`${r.added} new session${r.added === 1 ? "" : "s"}`); await load(); break; }
      case "g-clear": await put(`${base()}/garmin/key`, { key: "" }); await load(); break;
      case "c-save": await put("api/coach/settings", coachDraft()); S.coachDraft = null; toast("Saved"); await load(); break;
      case "c-models": { const r = await post("api/coach/models", coachDraft()); S.models = r.models; const keep = coachDraft(); render(); if (keep.model) $("#c-model").value = keep.model; toast(`${r.models.length} models`); break; }
      case "c-test": {
        el.disabled = true; $("#c-out").textContent = "Asking the model…";
        try {
          const r = await post("api/coach/test", coachDraft());
          $("#c-out").innerHTML = r.tools ? `<b class="done">Works</b>, including suggestions (${r.seconds} s).` : `<b class="over">Answers, but can't make suggestions</b> with this model (${r.seconds} s). It can still explain the plan.`;
        } catch (err) { $("#c-out").innerHTML = `<b class="over">${esc(err.message)}</b>`; } finally { el.disabled = false; }
        break;
      }
      case "import": case "import-pick": {
        const f = $("#imp-file").files[0]; if (!f) return toast("Choose the export file");
        const exp = JSON.parse(await f.text());
        const r = await post(`${base()}/import`, { export: exp, profile: el.dataset.v });
        if (r.choose) { $("#imp-choose").innerHTML = `<p>Which person in that file?</p>${r.choose.map((c) => `<button data-act="import-pick" data-v="${esc(c.id)}">${esc(c.name)} (${c.count})</button>`).join(" ")}`; return; }
        toast(`Imported ${r.added} sessions, ${r.checkins} notes, ${r.events} events`); await load(); break;
      }
      case "del-person": if (!confirmTwice(el, `Tap again: deletes ${P().name} and all their data`)) return; await api(base(), { method: "DELETE" }); S.pid = null; S.tab = "today"; await load(); break;
    }
  } catch (err) { toast(err.message); }
});
function confirmTwice(el, text) {
  if (el.dataset.armed) return true;
  el.dataset.armed = "1"; const old = el.textContent; el.textContent = text;
  setTimeout(() => { delete el.dataset.armed; el.textContent = old; }, 4000);
  return false;
}

document.addEventListener("change", (e) => {
  if (e.target.id === "c-prov") { S.coachDraft = e.target.value; S.models = null; render(); }
  if (e.target.id === "w-source") { S.wSourceDraft = e.target.value; $("#w-ha").hidden = e.target.value !== "ha"; }
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
load().catch((e) => { $("#main").innerHTML = `<div class="card"><p>Couldn't load: ${esc(e.message)}</p></div>`; });
