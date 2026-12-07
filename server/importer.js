// Brings history over from the earlier versions of this app (the claude.ai page or the old self-hosted one).
// What it keeps: sessions (as activities), how they felt and any notes (as check-ins), the profile numbers,
// and future goals (as events). Coach text and old plans are left behind on purpose.
// Sessions recorded on Garmin keep their Garmin id, so the Garmin sync recognises them and fills in the details.

const docsOf = (coll) => Object.entries(coll || {}).map(([id, v]) => [id, v && typeof v === "object" && v.data && typeof v.data === "object" && !("date" in v) ? v.data : v]);

// Which profiles does this export hold? The old page kept one person at the root and others under athletes/<id>/.
export function profilesIn(exp) {
  const c = exp?.collections || {};
  const out = [];
  if (c.sessions || c.runs) out.push({ id: "main", name: exp.athlete || (c.athletes?.main?.name) || "Main profile", count: Object.keys(c.sessions || c.runs).length });
  for (const k of Object.keys(c)) {
    const m = k.match(/^athletes\/([^/]+)\/(sessions|runs)$/);
    if (m) out.push({ id: m[1], name: docsOf(c.athletes).find(([id]) => id === m[1])?.[1]?.name || m[1], count: Object.keys(c[k]).length });
  }
  return out;
}

function pick(exp, profile, name) {
  const c = exp.collections || {};
  return profile === "main" ? c[name] : c[`athletes/${profile}/${name}`];
}
const SPORT = { ride: "ride", run: "run", climb: "climb", swim: "swim", walk: "walk", strength: "strength" };

export function convert(exp, profile = "main", today = "1970-01-01") {
  if (!exp || exp.format !== "trainingsched" || !exp.collections) throw new Error("That isn't an export from this app");
  const activities = [], checkins = [], events = [];
  const sessions = [...docsOf(pick(exp, profile, "sessions")), ...docsOf(pick(exp, profile, "runs")).map(([id, s]) => [id, { sport: s.type === "ride" ? "ride" : "run", kind: s.type, ...s }])];
  for (const [id, s] of sessions) {
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s.date || "")) continue;
    const g = String(s.fileName || "").match(/activity_(\d{6,})/);
    const aid = g ? `g${g[1]}` : `i${String(id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60)}`;
    const durationS = Math.round(s.durationS || 0);
    activities.push({
      id: aid, source: "import", extId: g ? g[1] : null, name: s.fileName ? "" : (s.kind || ""),
      date: s.date, start: s.startTime || null, sport: SPORT[s.sport] || "other",
      kind: s.kind === "race" ? "race" : null, label: s.kind || null, indoor: s.where === "indoor",
      durationS: Math.round(s.elapsedS || durationS), movingS: durationS,
      km: s.km ?? null, elevGain: s.elevGain ?? null, avgHr: s.avgHr ?? null, maxHr: s.maxHr ?? null,
      avgPower: s.avgPower ?? null, np: s.np ?? null, grade: s.grade || null,
    });
    const note = [s.notes, s.niggle ? `Niggle: ${s.niggle}` : ""].filter(Boolean).join(" · ").slice(0, 1000);
    if (s.rpe || note) checkins.push({ id: `c-${aid}`, activityId: aid, date: s.date, kind: "session", rpe: s.rpe ?? null, pain: {}, flags: [], note, at: s.createdAt || 0 });
  }
  for (const [id, gl] of docsOf(pick(exp, profile, "goals"))) {
    if (!gl?.date || gl.date < today) continue;
    const km = gl.km ?? +((String(gl.title || "").match(/(\d+(?:[.,]\d+)?)\s*km/i) || [])[1] || "").replace(",", ".");
    events.push({ id: `e-${id}`.slice(0, 80), name: String(gl.title || gl.name || "Event").replace(/\s*\d+(?:[.,]\d+)?\s*km\s*$/i, "").slice(0, 80), date: gl.date, sport: gl.sport === "ride" ? "ride" : "run", km: +km || null });
  }
  const prof = docsOf(pick(exp, profile, "config")).find(([id]) => id === "profile")?.[1] || {};
  const person = {};
  if (prof.about) person.about = String(prof.about).slice(0, 3000);
  if (prof.maxHr) person.hrMax = prof.maxHr;
  if (prof.restHr) person.hrRest = prof.restHr;
  if (prof.ftp) person.ftp = prof.ftp;
  return { activities, checkins, events, person };
}
