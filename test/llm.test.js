// The three model providers against fake servers speaking each API's shape.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { converse, listModels } from "../server/llm.js";

const listen = (srv) => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${srv.address().port}`)));
const tool = { name: "propose_change", description: "x", parameters: { type: "object", properties: { factor: { type: "number" } }, required: ["factor"] } };
function fake(handler) {
  const log = [];
  const srv = http.createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c;
    const body = b ? JSON.parse(b) : null;
    log.push({ url: req.url, headers: req.headers, body });
    const out = handler(req, body, log.length);
    res.writeHead(out.status || 200, { "content-type": "application/json" });
    res.end(JSON.stringify(out.json ?? out));
  });
  return { srv, log };
}

test("Mistral: OpenAI-style tool calls with string arguments, results sent back as tool messages", async () => {
  const { srv, log } = fake((req, body, n) => {
    if (req.method === "GET") return { data: [{ id: "mistral-small-latest" }, { id: "mistral-large-latest" }] };
    if (n === 1) return { choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: "", tool_calls: [{ id: "abc123XYZ", type: "function", function: { name: "propose_change", arguments: "{\"factor\": 0.7}" } }] } }] };
    return { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Ease this week." } }] };
  });
  const base = await listen(srv);
  const seen = [];
  const out = await converse({ provider: "mistral", base, key: "mk-1", model: "mistral-large-latest" }, {
    system: "SYS", messages: [{ role: "user", content: "hi" }], tools: [tool], onTool: async (name, input) => { seen.push([name, input]); return "ok"; },
  });
  assert.equal(out.text, "Ease this week.");
  assert.deepEqual(seen, [["propose_change", { factor: 0.7 }]]);
  assert.equal(log[0].url, "/v1/chat/completions");
  assert.equal(log[0].headers.authorization, "Bearer mk-1");
  assert.equal(log[0].body.messages[0].role, "system");
  assert.equal(log[0].body.tools[0].type, "function");
  const second = log[1].body.messages;
  assert.equal(second.at(-2).tool_calls[0].id, "abc123XYZ");
  assert.deepEqual(second.at(-1), { role: "tool", tool_call_id: "abc123XYZ", name: "propose_change", content: "ok" });
  assert.deepEqual(await listModels({ provider: "mistral", base, key: "mk-1" }), ["mistral-large-latest", "mistral-small-latest"]);
  srv.close();
});

test("Mistral: a wrong key says so", async () => {
  const { srv } = fake(() => ({ status: 401, json: { message: "Unauthorized" } }));
  const base = await listen(srv);
  await assert.rejects(converse({ provider: "mistral", base, key: "bad", model: "m" }, { system: "s", messages: [{ role: "user", content: "x" }], onTool: async () => "" }), /didn't accept the API key/);
  srv.close();
});

test("Ollama: native /api/chat with a big context window, object arguments, think tags removed", async () => {
  const { srv, log } = fake((req, body, n) => {
    if (req.url === "/api/tags") return { models: [{ name: "qwen3:8b" }, { name: "llama3.1:8b" }] };
    if (n === 1) return { message: { role: "assistant", content: "", tool_calls: [{ function: { name: "propose_change", arguments: { factor: 0.8 } } }] }, done: true };
    return { message: { role: "assistant", content: "<think>hmm</think>Hold the week." }, done: true };
  });
  const base = await listen(srv);
  const seen = [];
  const out = await converse({ provider: "ollama", base: base + "/v1/", model: "qwen3:8b" }, {
    system: "SYS", messages: [{ role: "user", content: "hi" }], tools: [tool], onTool: async (n, i) => { seen.push(i); return "ok"; },
  });
  assert.equal(out.text, "Hold the week.");
  assert.deepEqual(seen, [{ factor: 0.8 }]);
  assert.equal(log[0].url, "/api/chat");
  assert.equal(log[0].body.stream, false);
  assert.ok(log[0].body.options.num_ctx >= 16384);
  assert.equal(log[1].body.messages.at(-1).role, "tool");
  assert.deepEqual(await listModels({ provider: "ollama", base }), ["llama3.1:8b", "qwen3:8b"]);
  srv.close();
});

test("Ollama: a model without tool support still answers, flagged noTools", async () => {
  const { srv, log } = fake((req, body) => {
    if (body.tools) return { status: 400, json: { error: "registry.ollama.ai/library/gemma2:2b does not support tools" } };
    return { message: { role: "assistant", content: "Easy run today." }, done: true };
  });
  const base = await listen(srv);
  const out = await converse({ provider: "ollama", base, model: "gemma2:2b" }, { system: "s", messages: [{ role: "user", content: "x" }], tools: [tool], onTool: async () => "" });
  assert.equal(out.text, "Easy run today.");
  assert.equal(out.noTools, true);
  assert.equal(log.length, 2);
  srv.close();
});

test("Ollama not running: a clear message", async () => {
  await assert.rejects(converse({ provider: "ollama", base: "http://127.0.0.1:9", model: "x" }, { system: "s", messages: [{ role: "user", content: "x" }], onTool: async () => "" }), /Couldn't reach Ollama/);
});

test("missing settings are explained", async () => {
  await assert.rejects(converse({ provider: "", model: "" }, { system: "s", messages: [] }), /Choose a model provider/);
  await assert.rejects(converse({ provider: "mistral", model: "m", key: "" }, { system: "s", messages: [] }), /Add a Mistral API key/);
  await assert.rejects(converse({ provider: "ollama", model: "" }, { system: "s", messages: [] }), /Choose a model/);
});
