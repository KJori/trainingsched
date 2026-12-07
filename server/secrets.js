// Keys live in their own file (mode 600), never in the data store, exports or the page.
// The page can set or clear them; it only ever sees whether one is set and its last four characters.
// Anything not set in the page falls back to the environment (COACH_PROVIDER, COACH_MODEL, ANTHROPIC_API_KEY, MISTRAL_API_KEY, OLLAMA_BASE_URL).
import fs from "node:fs";
import { PROVIDERS } from "./llm.js";

export function openSecrets(file, env = process.env) {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(file, "utf8")) || {}; }
  catch (e) { if (e.code !== "ENOENT") console.warn(`Couldn't read ${file}: ${e.message}`); }
  const save = () => { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(s, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); };
  const hint = (k) => (k ? { set: true, hint: `…${k.slice(-4)}` } : { set: false });
  const envKey = (p) => (p === "anthropic" ? env.ANTHROPIC_API_KEY : p === "mistral" ? env.MISTRAL_API_KEY : "") || "";
  const c = () => (s.coach ||= {});

  function provider() {
    if (c().provider !== undefined) return c().provider;
    const e = (env.COACH_PROVIDER || "").toLowerCase();
    if (PROVIDERS[e]) return e;
    return envKey("anthropic") ? "anthropic" : envKey("mistral") ? "mistral" : "";
  }
  const keyOf = (p) => (c().keys || {})[p] || envKey(p);
  const modelOf = (p) => (c().models || {})[p] || (p === provider() && env.COACH_MODEL) || PROVIDERS[p]?.model || "";
  const baseOf = (p) => (p === "ollama" && c().ollamaBase) || PROVIDERS[p]?.base() || "";

  return {
    // The config the coach runs with, or a draft from the page laid over it (for Test and model lists).
    coach(draft = {}) {
      const p = draft.provider ?? provider();
      return { provider: p, model: draft.model || modelOf(p), key: draft.key || keyOf(p), base: p === "ollama" && draft.base ? draft.base : baseOf(p) };
    },
    setCoach({ provider: p, model, key, base }) {
      if (p !== undefined) { if (p && !PROVIDERS[p]) throw Object.assign(new Error(`Unknown provider "${p}"`), { status: 400 }); c().provider = p; }
      const cur = c().provider ?? provider();
      if (typeof model === "string") { c().models ||= {}; if (model.trim()) c().models[cur] = model.trim().slice(0, 120); else delete c().models[cur]; }
      if (typeof key === "string" && PROVIDERS[cur]?.needsKey) { c().keys ||= {}; if (key.trim()) c().keys[cur] = key.trim().slice(0, 500); else delete c().keys[cur]; }
      if (typeof base === "string" && cur === "ollama") {
        if (base.trim() && !/^https?:\/\/[^\s/]+/i.test(base.trim())) throw Object.assign(new Error("The Ollama address should start with http:// or https://"), { status: 400 });
        c().ollamaBase = base.trim().replace(/\/+$/, "") || undefined;
      }
      save();
    },
    ha: () => ({ url: (s.ha || {}).url || env.HA_URL || "", token: (s.ha || {}).token || env.HA_TOKEN || "" }),
    setHa(url, token) {
      s.ha ||= {};
      if (typeof url === "string") s.ha.url = url.trim().replace(/\/+$/, "") || undefined;
      if (typeof token === "string") { if (token.trim()) s.ha.token = token.trim().slice(0, 1000); else delete s.ha.token; }
      save();
    },
    // Phones: only a hash of each token is kept.
    addDevice(id, pid, hash) { s.devices ||= {}; s.devices[id] = { pid, hash }; save(); },
    removeDevice(id) { if (s.devices && s.devices[id]) { delete s.devices[id]; save(); } },
    deviceByHash(hash) { for (const [id, d] of Object.entries(s.devices || {})) if (d.hash === hash) return { id, pid: d.pid }; return null; },
    garminKey: (pid) => (s.garmin || {})[pid] || "",
    setGarmin(pid, key) {
      s.garmin ||= {};
      if (key && key.trim()) s.garmin[pid] = key.trim().slice(0, 2000); else delete s.garmin[pid];
      save();
    },
    view(pid) {
      const p = provider();
      const k = keyOf(p);
      return {
        coach: {
          provider: p, model: modelOf(p), base: p === "ollama" ? baseOf(p) : "",
          ...hint(PROVIDERS[p]?.needsKey ? k : ""), fromEnv: !!k && !(c().keys || {})[p],
          ready: !!PROVIDERS[p] && !!modelOf(p) && (!PROVIDERS[p].needsKey || !!k),
          providers: Object.entries(PROVIDERS).map(([id, x]) => ({ id, label: x.label, needsKey: x.needsKey, model: modelOf(id), keySet: !!keyOf(id), keyHelp: x.keyHelp || "", base: id === "ollama" ? baseOf(id) : "" })),
        },
        garmin: pid ? hint((s.garmin || {})[pid]) : undefined,
        ha: { url: (s.ha || {}).url || env.HA_URL || "", ...hint((s.ha || {}).token || env.HA_TOKEN || "") },
      };
    },
  };
}
