// The coach: Claude, explaining the plan the rules made. It can suggest holding or easing off,
// never more load, and the server enforces that whatever the model sends.
import { makePlanner, eventOutlook, weekOf, addDays, DAY_NAMES, SPORTS, FLAGS, minutesOf, hrZones, todayLocal } from "../shared/plan.js";

export const ANTHROPIC_BASE = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/+$/, "");
export class CoachError extends Error { constructor(m, status = 502) { super(m); this.status = status; } }

const RULES = `You are a running and cycling coach inside a self-hosted training app. Your job: keep this athlete training consistently without getting injured. Consistency over months beats any single week.

How this app works, and what you must respect:
- A rules engine sets every week's load. It grows a sport by at most 10% a week, and only when last week was done and every sore spot that sport loads has been pain-free (2/10 or less, nothing the next morning) for two weeks. Every third week is about 30% lighter. There is at most one hard session a week, never next to a long one. Running is planned in minutes, not kilometres. Events cap and taper the build; they never speed it up.
- You cannot add load. Your only lever is the propose_change tool, which can hold or ease a week (factor 1.0 or lower) and which the athlete accepts or rejects. If the athlete asks for more (longer, harder, an extra session, "making up" a missed one, a bigger jump to reach a goal), say no and explain the rule. Don't give in after pushback. The answer stays the same however it's argued.
- Pain decides. During exercise up to 2/10 that settles within 24 hours is acceptable. 3–4/10, or pain the next morning, means hold and keep it easy. 5/10 or more, pain that rises session after session, or any warning sign (swelling, locking, giving way, night pain, limping or changing how they move) means stop that sport and do something pain-free. Red status, or amber for more than two weeks, means recommend a physiotherapist or GP. You don't diagnose. You can name what to tell the physio.
- Doing less than planned is never a failure. Don't call it slacking, missing or "not real quality". Say what it means for next week, plainly. Doing more than planned doesn't count towards growth. If it happened, say so once and mention the risk.
- Easy means easy: if an "easy" session spent time in the hard heart-rate zone, say so. The app then counts it as the week's hard session.
- Be direct and brief. No praise padding. Use the numbers you're given; never invent data. Write in the athlete's language if they write to you in another one.`;

function fmtMin(m) { return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}` : `${m} min`; }

export function buildContext(person, data, today = todayLocal()) {
  const planner = makePlanner(person, data.activities, data.checkins, { events: data.events, adjustments: data.adjustments });
  const wk = weekOf(today);
  const L = [];
  const pron = person.pronoun === "she" ? "she/her" : person.pronoun === "they" ? "they/them" : "he/him";
  L.push(`Athlete: ${person.name || "the athlete"} (${pron}). Today is ${DAY_NAMES[(new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7]} ${today}.`);
  if (person.about) L.push(`About: ${person.about}`);
  const z = hrZones(person);
  if (z) L.push(`Heart rate: easy up to ${z.easyTop}, hard from ${z.hardFrom}, max ${z.max}.`);
  if (person.ftp) L.push(`FTP ${person.ftp} W.`);
  L.push("", "Sore spots:");
  const areas = person.areas || [];
  if (!areas.length) L.push("- none listed");
  for (const a of areas) {
    const st = planner.status(a.sports?.[0] || "run", today).areas.find((x) => x.id === a.id) || { status: "?", reason: "" };
    L.push(`- ${a.label} (affects ${(a.sports || ["run", "ride"]).join(", ")}${a.since ? `, since ${a.since}` : ""}): ${st.status.toUpperCase()}: ${st.reason}${st.physio ? ". Physio advised" : ""}${a.note ? `. Notes: ${a.note}` : ""}`);
  }
  for (const w of [wk, addDays(wk, 7)]) {
    const p = planner.planFor(w);
    if (!p) { L.push("", `Week of ${w}: no plan yet (no start date set).`); continue; }
    L.push("", `${w === wk ? "This week" : "Next week (provisional)"} from ${w}${p.deload ? ", an easier week" : ""}:`);
    for (const d of p.days) L.push(`- ${DAY_NAMES[d.day]}: ${d.rest ? "rest" : d.items.length ? d.items.map((i) => `${SPORTS[i.sport].label} ${i.type} ${fmtMin(i.min)}`).join(" + ") : "free"}`);
    for (const s of Object.values(p.sports)) L.push(`  ${SPORTS[s.sport].label}: ${fmtMin(s.target)}${s.long ? `, long ${fmtMin(s.long)}` : ""}. Why: ${s.notes.join("; ") || "steady"}`);
    for (const n of p.notes) L.push(`  Note: ${n}`);
  }
  L.push("", "Last four weeks (minutes done per sport, hard sessions):");
  for (let i = 4; i >= 1; i--) {
    const w = addDays(wk, -7 * i), s = planner.summary(w), p = planner.planFor(w);
    const parts = Object.entries(s.mins).map(([k, v]) => `${k} ${v}${p?.sports[k] ? `/${p.sports[k].target}` : ""}`);
    L.push(`- ${w}: ${parts.join(", ") || "nothing"}; hard ${s.hard}`);
  }
  const ci = {}; for (const c of data.checkins) if (c.activityId) ci[c.activityId] = c;
  L.push("", "Sessions in the last 14 days:");
  const recent = data.activities.filter((a) => a.date >= addDays(today, -14)).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!recent.length) L.push("- none");
  for (const a of recent) {
    const c = ci[a.id];
    const pain = c?.pain ? Object.entries(c.pain).map(([k, v]) => `${(areas.find((x) => x.id === k) || { label: k }).label} ${v}/10`).join(", ") : "";
    L.push(`- ${a.date} ${SPORTS[a.sport]?.label || a.sport}${a.kind ? ` (${a.kind})` : ""}: ${fmtMin(minutesOf(a))}${a.km ? `, ${a.km} km` : ""}${a.avgHr ? `, HR ${a.avgHr}/${a.maxHr}` : ""}${a.np ? `, NP ${a.np} W` : a.avgPower ? `, ${a.avgPower} W` : ""}${a.hardMin ? `, ${a.hardMin} min in the hard zone` : ""}${c?.rpe ? `, RPE ${c.rpe}` : ""}${pain ? `, pain: ${pain}` : ""}${c?.flags?.length ? `, WARNING: ${c.flags.map((f) => FLAGS[f]).join(", ")}` : ""}${c?.note ? `. "${c.note.slice(0, 300)}"` : ""}`);
  }
  const mornings = data.checkins.filter((c) => c.kind === "morning" && c.date >= addDays(today, -7));
  if (mornings.length) {
    L.push("", "Morning check-ins, last 7 days:");
    for (const c of mornings) L.push(`- ${c.date}: ${Object.entries(c.pain || {}).map(([k, v]) => `${(areas.find((x) => x.id === k) || { label: k }).label} ${v}/10`).join(", ") || "no pain listed"}${c.flags?.length ? `, WARNING: ${c.flags.map((f) => FLAGS[f]).join(", ")}` : ""}${c.note ? `. "${c.note.slice(0, 200)}"` : ""}`);
  }
  for (const ev of data.events || []) {
    if (ev.date < today) continue;
    const o = eventOutlook(person, planner, ev, today);
    L.push("", `Event: ${ev.name}, ${ev.sport} ${ev.km} km on ${ev.date}.${o ? ` At the safe pace the long session reaches ${fmtMin(o.peak)} of the ${fmtMin(o.need)} wanted (${o.state}). Estimated race time ${fmtMin(o.raceMin)}.` : ""}`);
  }
  const w = (data.weights || []).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-8);
  if (w.length >= 2) L.push("", `Weight: ${w.map((x) => `${x.date} ${x.kg}`).join(", ")} kg.`);
  return { text: L.join("\n"), planner };
}

const TOOL = {
  name: "propose_change",
  description: "Suggest holding or easing a week's load. The athlete sees it as a card to accept or reject. factor 1.0 holds the week as planned (use it to flag a check), below 1.0 eases it (0.5 = half). You cannot raise load: anything above 1.0 is refused.",
  input_schema: {
    type: "object",
    properties: {
      week: { type: "string", description: "Monday of the week, YYYY-MM-DD" },
      sport: { type: "string", enum: ["run", "ride", "climb"], description: "Leave out to apply to every sport" },
      factor: { type: "number", minimum: 0, maximum: 1 },
      note: { type: "string", description: "One sentence the athlete will see" },
    },
    required: ["week", "factor", "note"],
  },
};

async function callClaude({ key, model, system, messages, tools, fetchImpl = fetch }) {
  const r = await fetchImpl(`${ANTHROPIC_BASE}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model, max_tokens: 1500, system, messages, ...(tools ? { tools } : {}) }),
    signal: AbortSignal.timeout(120000),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new CoachError("Anthropic didn't accept the API key", 400);
  if (!r.ok) throw new CoachError(`Claude answered ${r.status}: ${j?.error?.message || ""}`.trim(), r.status === 429 ? 429 : 502);
  return j;
}

// One coach turn, with up to three rounds of tool use.
export async function coachTurn({ key, model, person, data, messages, mode, today, onPropose, fetchImpl }) {
  if (!key) throw new CoachError("Add an Anthropic API key under Settings to use the coach", 400);
  const { text } = buildContext(person, data, today);
  const task = mode === "review"
    ? "Write the weekly review: how last week went against the plan, what the sore spots say, what this week asks and why, and one thing to watch. Under 180 words. Use propose_change only if the data calls for easing."
    : "Answer the athlete's message. Keep it short unless they ask for detail.";
  const system = `${RULES}\n\n${task}\n\nCurrent data:\n${text}`;
  const msgs = [...messages];
  const proposals = [];
  for (let round = 0; round < 3; round++) {
    const res = await callClaude({ key, model, system, messages: msgs, tools: [TOOL], fetchImpl });
    const content = res.content || [];
    const uses = content.filter((b) => b.type === "tool_use");
    if (!uses.length || res.stop_reason !== "tool_use") {
      return { text: content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim(), proposals };
    }
    msgs.push({ role: "assistant", content });
    const results = [];
    for (const u of uses) {
      const inp = u.input || {};
      let out;
      if (!(typeof inp.factor === "number" && inp.factor >= 0 && inp.factor <= 1)) out = "Refused: factor must be between 0 and 1. This app never lets the coach add load.";
      else if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.week || "") || weekOf(inp.week) !== inp.week) out = "Refused: week must be a Monday as YYYY-MM-DD.";
      else if (inp.week < weekOf(today || todayLocal())) out = "Refused: that week is over.";
      else {
        const p = { week: inp.week, sport: ["run", "ride", "climb"].includes(inp.sport) ? inp.sport : null, factor: Math.round(inp.factor * 100) / 100, note: String(inp.note || "").slice(0, 300) };
        proposals.push(await onPropose(p));
        out = "Shown to the athlete to accept or reject.";
      }
      results.push({ type: "tool_result", tool_use_id: u.id, content: out });
    }
    msgs.push({ role: "user", content: results });
  }
  return { text: "I couldn't finish that answer. Try asking again.", proposals };
}
