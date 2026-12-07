// Keys live in their own file (mode 600), never in the data store, exports or the page.
// The page can set or clear them; it only ever sees whether one is set and its last four characters.
import fs from "node:fs";

export function openSecrets(file, env = process.env) {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(file, "utf8")) || {}; }
  catch (e) { if (e.code !== "ENOENT") console.warn(`Couldn't read ${file}: ${e.message}`); }
  const save = () => { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(s, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); };
  const hint = (k) => (k ? { set: true, hint: `…${k.slice(-4)}` } : { set: false });
  return {
    anthropicKey: () => s.anthropicKey || env.ANTHROPIC_API_KEY || "",
    model: () => s.model || env.COACH_MODEL || "claude-sonnet-5-5",
    garminKey: (pid) => (s.garmin || {})[pid] || "",
    setAnthropic(key, model) {
      if (typeof key === "string") { if (key.trim()) s.anthropicKey = key.trim().slice(0, 500); else delete s.anthropicKey; }
      if (typeof model === "string") { if (model.trim()) s.model = model.trim().slice(0, 100); else delete s.model; }
      save();
    },
    setGarmin(pid, key) {
      s.garmin ||= {};
      if (key && key.trim()) s.garmin[pid] = key.trim().slice(0, 2000); else delete s.garmin[pid];
      save();
    },
    view(pid) {
      return {
        coach: { ...hint(s.anthropicKey || env.ANTHROPIC_API_KEY || ""), fromEnv: !s.anthropicKey && !!env.ANTHROPIC_API_KEY, model: s.model || env.COACH_MODEL || "claude-sonnet-5-5" },
        garmin: pid ? hint((s.garmin || {})[pid]) : undefined,
      };
    },
  };
}
