// The coach's model: Claude (Anthropic), Mistral, or a local model through Ollama.
// One loop for all three: send the conversation with the propose_change tool, run any tool calls
// through onTool, send the results back, and stop at the first plain answer (three rounds at most).

const env = process.env;
export const PROVIDERS = {
  anthropic: { label: "Claude (Anthropic)", needsKey: true, base: () => env.ANTHROPIC_BASE_URL || "https://api.anthropic.com", model: "claude-sonnet-5-5", keyHelp: "console.anthropic.com → API keys" },
  mistral: { label: "Mistral", needsKey: true, base: () => env.MISTRAL_BASE_URL || "https://api.mistral.ai", model: "mistral-medium-latest", keyHelp: "console.mistral.ai → API keys" },
  ollama: { label: "Ollama (local)", needsKey: false, base: () => env.OLLAMA_BASE_URL || (env.TS_DOCKER ? "http://host.docker.internal:11434" : "http://127.0.0.1:11434"), model: "" },
};
const TIMEOUT = () => Math.max(10000, parseInt(env.COACH_TIMEOUT_MS || "300000", 10));
const NUM_CTX = () => Math.max(4096, parseInt(env.OLLAMA_NUM_CTX || "16384", 10));
export class LlmError extends Error { constructor(m, status = 502) { super(m); this.status = status; } }
const trim = (b) => String(b || "").replace(/\/+$/, "").replace(/\/v1$/, "");

async function post(url, headers, body, what) {
  let r;
  try { r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT()) }); }
  catch (e) {
    if (e.name === "TimeoutError") throw new LlmError(`${what} took too long to answer`, 504);
    throw new LlmError(`Couldn't reach ${what} at ${new URL(url).origin} (${e.cause?.code || e.message})`, 502);
  }
  const text = await r.text();
  let j = {}; try { j = JSON.parse(text); } catch {}
  if (!r.ok) {
    const msg = j?.error?.message || j?.message || (typeof j?.error === "string" ? j.error : "") || text.slice(0, 200);
    const err = new LlmError(r.status === 401 || r.status === 403 ? `${what} didn't accept the API key` : `${what} answered ${r.status}${msg ? `: ${msg}` : ""}`, r.status === 429 ? 429 : r.status === 401 || r.status === 403 ? 400 : 502);
    err.raw = msg;
    throw err;
  }
  return j;
}
async function get(url, headers, what) {
  let r;
  try { r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) }); }
  catch (e) { throw new LlmError(`Couldn't reach ${what} at ${new URL(url).origin} (${e.cause?.code || e.message})`); }
  if (r.status === 401 || r.status === 403) throw new LlmError(`${what} didn't accept the API key`, 400);
  if (!r.ok) throw new LlmError(`${what} answered ${r.status}`);
  return r.json();
}
const args = (a) => { if (a && typeof a === "object") return a; try { return JSON.parse(a || "{}"); } catch { return {}; } };

// ---- one adapter per API shape ----
const adapters = {
  anthropic: {
    what: "Claude",
    async call(cfg, system, msgs, tools) {
      const j = await post(`${trim(cfg.base)}/v1/messages`, { "x-api-key": cfg.key, "anthropic-version": "2023-06-01" },
        { model: cfg.model, max_tokens: 1500, system, messages: msgs, ...(tools ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}) }, "Claude");
      const content = j.content || [];
      return {
        text: content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim(),
        calls: j.stop_reason === "tool_use" ? content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, input: b.input || {} })) : [],
        assistant: { role: "assistant", content },
      };
    },
    results: (calls, outs) => [{ role: "user", content: calls.map((c, i) => ({ type: "tool_result", tool_use_id: c.id, content: outs[i] })) }],
    models: async (cfg) => (await get(`${trim(cfg.base)}/v1/models?limit=100`, { "x-api-key": cfg.key, "anthropic-version": "2023-06-01" }, "Claude")).data?.map((m) => m.id) || [],
  },
  mistral: { // OpenAI-style chat completions
    what: "Mistral",
    async call(cfg, system, msgs, tools) {
      const j = await post(`${trim(cfg.base)}/v1/chat/completions`, { authorization: `Bearer ${cfg.key}` },
        { model: cfg.model, max_tokens: 1500, messages: [{ role: "system", content: system }, ...msgs], ...(tools ? { tools: tools.map((t) => ({ type: "function", function: t })), tool_choice: "auto" } : {}) }, "Mistral");
      const m = j.choices?.[0]?.message || {};
      const calls = (m.tool_calls || []).map((c) => ({ id: c.id, name: c.function?.name, input: args(c.function?.arguments) }));
      return { text: (typeof m.content === "string" ? m.content : (m.content || []).map((x) => x.text || "").join("")).trim(), calls, assistant: { role: "assistant", content: m.content || "", tool_calls: m.tool_calls } };
    },
    results: (calls, outs) => calls.map((c, i) => ({ role: "tool", tool_call_id: c.id, name: c.name, content: outs[i] })),
    models: async (cfg) => (await get(`${trim(cfg.base)}/v1/models`, { authorization: `Bearer ${cfg.key}` }, "Mistral")).data?.map((m) => m.id) || [],
  },
  ollama: { // Ollama's own /api/chat, so the context window can be set (its OpenAI-style endpoint can't)
    what: "Ollama",
    async call(cfg, system, msgs, tools) {
      const j = await post(`${trim(cfg.base)}/api/chat`, {},
        { model: cfg.model, stream: false, options: { num_ctx: NUM_CTX() }, messages: [{ role: "system", content: system }, ...msgs], ...(tools ? { tools: tools.map((t) => ({ type: "function", function: t })) } : {}) }, "Ollama");
      const m = j.message || {};
      const calls = (m.tool_calls || []).map((c, i) => ({ id: `call${i}`, name: c.function?.name, input: args(c.function?.arguments) }));
      return { text: String(m.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim(), calls, assistant: { role: "assistant", content: m.content || "", tool_calls: m.tool_calls } };
    },
    results: (calls, outs) => calls.map((c, i) => ({ role: "tool", tool_name: c.name, content: outs[i] })),
    models: async (cfg) => (await get(`${trim(cfg.base)}/api/tags`, {}, "Ollama")).models?.map((m) => m.name) || [],
  },
};

export function check(cfg) {
  const P = PROVIDERS[cfg.provider];
  if (!P) throw new LlmError("Choose a model provider under Settings to use the coach", 400);
  if (P.needsKey && !cfg.key) throw new LlmError(`Add a ${P.label} API key under Settings to use the coach`, 400);
  if (!cfg.model) throw new LlmError("Choose a model first", 400);
}

// Runs the conversation. messages: [{role: "user"|"assistant", content: string}].
// onTool(name, input) returns the text sent back to the model.
export async function converse(cfg, { system, messages, tools, onTool }) {
  check(cfg);
  const A = adapters[cfg.provider];
  const msgs = messages.map((m) => ({ role: m.role, content: m.content }));
  let useTools = tools && tools.length ? tools : null, noTools = false;
  for (let round = 0; round < 3; round++) {
    let res;
    try { res = await A.call(cfg, system, msgs, useTools); }
    catch (e) {
      // Some local models can't use tools: answer without them rather than not at all.
      if (useTools && cfg.provider === "ollama" && /tool/i.test(e.raw || e.message)) { useTools = null; noTools = true; round--; continue; }
      throw e;
    }
    if (!res.calls.length) return { text: res.text, noTools };
    msgs.push(res.assistant);
    const outs = [];
    for (const c of res.calls) outs.push(await onTool(c.name, c.input));
    msgs.push(...A.results(res.calls, outs));
  }
  return { text: "I couldn't finish that answer. Try asking again.", noTools };
}

export async function listModels(cfg) {
  const P = PROVIDERS[cfg.provider];
  if (!P) throw new LlmError("Unknown provider", 400);
  if (P.needsKey && !cfg.key) throw new LlmError(`Add the ${P.label} API key first`, 400);
  return (await adapters[cfg.provider].models(cfg)).sort();
}
