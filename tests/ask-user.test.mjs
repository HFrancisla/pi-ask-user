import test from "node:test";
import assert from "node:assert/strict";
import { Value } from "typebox/value";
import registerAskUser from "../index.ts";

function fixture({
  mode = "tui",
  hasUI = true,
  selects = [],
  inputs = [],
  selectImpl,
  inputImpl,
  customImpl
} = {}) {
  let tool;
  const calls = { select: [], input: [], notify: [], custom: [] };
  const pi = { registerTool(value) { tool = value; } };
  registerAskUser(pi);
  let si = 0;
  let ii = 0;
  const ui = {
    async select(question, options, opts) {
      calls.select.push({ question, options, opts });
      if (selectImpl) return selectImpl(question, options, opts, calls.select.length);
      if (si >= selects.length) throw new Error("select mock exhausted");
      const item = selects[si++];
      return typeof item === "number" ? options[item < 0 ? options.length + item : item] : item;
    },
    async input(question, placeholder, opts) {
      calls.input.push({ question, placeholder, opts });
      if (inputImpl) return inputImpl(question, placeholder, opts, calls.input.length);
      if (ii >= inputs.length) throw new Error("input mock exhausted");
      return inputs[ii++];
    },
    notify(message, level) { calls.notify.push({ message, level }); }
  };
  if (customImpl) ui.custom = (...args) => {
    calls.custom.push(args);
    return customImpl(...args);
  };
  const ctx = { mode, hasUI, ui };
  return { tool, ctx, calls, run: (params, signal) => tool.execute("test-call", params, signal, undefined, ctx) };
}

function expectStatus(result, status, answers = []) {
  assert.equal(result.details.status, status);
  assert.equal(result.details.cancelled, status !== "answered");
  if (status === "answered") {
    assert.equal(result.details.answers.length, 1, "one question should produce one answer object");
    const record = result.details.answers[0];
    assert.equal(record.questionIndex, 0);
    assert.equal(record.question, result.details.question);
    assert.ok(["option", "custom", "multi"].includes(record.kind));
    assert.deepEqual(record.kind === "multi" ? record.selected : [record.answer], answers);
  } else {
    assert.deepEqual(result.details.answers, [], "cancelled or invalid question has no answer objects");
  }
  assert.match(result.content[0].text, status === "answered" ? /^User answered:/ : /User |Invalid /);
}

test("registers one lean model-only tool without system prompt injections", () => {
  const { tool } = fixture();
  assert.equal(tool.name, "ask_user_question");
  assert.equal(tool.exposure, "model-only");
  assert.equal(tool.executionMode, "sequential");
  assert.equal(tool.promptSnippet, undefined);
  assert.equal(tool.promptGuidelines, undefined);
  assert.match(tool.description, /decision or missing information is necessary to proceed/);
  assert.match(tool.description, /Do not guess/);
  assert.match(tool.description, /UI adds one automatically/);
  assert.equal(Object.keys(tool.parameters.properties).length, 3);
  const declaration = JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters });
  assert.ok(declaration.length < 1500, "tool declaration is too large: " + declaration.length);
});

test("uses real TypeBox runtime validation", () => {
  const { tool } = fixture();
  assert.equal(Value.Check(tool.parameters, { question: "确认吗？" }), true);
  assert.equal(Value.Check(tool.parameters, { question: "A?", options: ["a", "b"], multiSelect: true }), true);
  assert.equal(Value.Check(tool.parameters, { question: "A?", options: ["a"] }), false);
  assert.equal(Value.Check(tool.parameters, { question: "A?", options: Array(9).fill("a") }), false);
  assert.equal(Value.Check(tool.parameters, { question: "" }), false);
  assert.equal(Value.Check(tool.parameters, { question: "A?", options: ["a", "b"], multiSelect: "true" }), false);
});

test("free-text answer is trimmed; no selector shown", async () => {
  const f = fixture({ inputs: ["  PostgreSQL  "] });
  const r = await f.run({ question: " Which DB? " });
  expectStatus(r, "answered", ["PostgreSQL"]);
  assert.equal(r.details.mode, "text");
  assert.equal(r.details.question, "Which DB?");
  assert.equal(r.details.answers[0].kind, "custom");
  assert.equal(f.calls.select.length, 0);
});

test("free-text accepts Unicode and multiline input", async () => {
  const f = fixture({ inputs: [" 南京\nAI 应用 "] });
  expectStatus(await f.run({ question: "Describe?" }), "answered", ["南京\nAI 应用"]);
});

test("free-text empty answer is not treated as approval", async () => {
  const f = fixture({ inputs: ["   "] });
  expectStatus(await f.run({ question: "Describe?" }), "cancelled");
  assert.equal(f.calls.input.length, 1);
});

test("free-text Escape is cancelled", async () => {
  const f = fixture({ inputs: [undefined] });
  expectStatus(await f.run({ question: "Describe?" }), "cancelled");
});

test("single-choice returns original choice without prefix", async () => {
  const f = fixture({ selects: [1] });
  const result = await f.run({ question: "Choose?", options: ["Redis", "Postgres"] });
  expectStatus(result, "answered", ["Postgres"]);
  assert.equal(result.details.answers[0].kind, "option");
  assert.equal(f.calls.select[0].options[1], "2. Postgres");
});

test("single-choice other supports custom text", async () => {
  const f = fixture({ selects: [-1], inputs: [" MongoDB "] });
  const result = await f.run({ question: "Choose?", options: ["Redis", "Postgres"] });
  expectStatus(result, "answered", ["MongoDB"]);
  assert.equal(result.details.answers[0].kind, "custom");
});

test("single-choice Escape cancels", async () => {
  const f = fixture({ selects: [undefined] });
  expectStatus(await f.run({ question: "Choose?", options: ["A", "B"] }), "cancelled");
});

test("single-choice other empty input cancels", async () => {
  const f = fixture({ selects: [-1], inputs: [""] });
  expectStatus(await f.run({ question: "Choose?", options: ["A", "B"] }), "cancelled");
});

test("single-choice returns unavailable on unexpected UI item", async () => {
  const f = fixture({ selects: ["not in options"] });
  expectStatus(await f.run({ question: "Choose?", options: ["A", "B"] }), "unavailable");
  assert.equal(f.calls.select.length, 1);
});

test("single-choice model-supplied built-in other label is removed from the picker", async () => {
  const f = fixture({ selects: [0] });
  expectStatus(await f.run({ question: "Choose?", options: ["✎ 自定义回答", "A"] }), "answered", ["A"]);
  assert.deepEqual(f.calls.select[0].options, ["1. A", "✎ 自定义"]);
});

test("meaningful none-of-the-above option is preserved without asking to self-fill", async () => {
  const f = fixture({ selects: [1] });
  expectStatus(await f.run({ question: "Choose?", options: ["A", "以上都不算"] }), "answered", ["以上都不算"]);
  assert.equal(f.calls.select[0].options.length, 3);
});

test("all options being self-fill choices falls back to free-text", async () => {
  const f = fixture({ inputs: ["自拟答案"] });
  const result = await f.run({ question: "Choose?", options: ["其他", "以上都不算，我自己填"], multiSelect: true });
  expectStatus(result, "answered", ["自拟答案"]);
  assert.equal(result.details.mode, "text");
  assert.equal(f.calls.select.length, 0);
});

test("multi-choice selections preserve option order even if picked in reverse", async () => {
  const f = fixture({ selects: [1, 0, -2] });
  const result = await f.run({ question: "Which?", options: ["A", "B", "C"], multiSelect: true });
  expectStatus(result, "answered", ["A", "B"]);
  assert.equal(result.details.answers[0].kind, "multi");
  assert.equal(result.details.answers[0].answer, null);
  assert.equal(f.calls.select.length, 3);
  assert.match(f.calls.select[2].options[0], /^\[x\]/);
});

test("multi-choice can deselect prior selection", async () => {
  const f = fixture({ selects: [0, 1, 0, -2] });
  expectStatus(await f.run({ question: "Which?", options: ["A", "B"], multiSelect: true }), "answered", ["B"]);
});

test("multi-choice custom answer replaces any already selected options in RPC fallback", async () => {
  const f = fixture({ selects: [1, -3], inputs: ["C++"] });
  const result = await f.run({ question: "Which?", options: ["A", "B"], multiSelect: true });
  expectStatus(result, "answered", ["C++"]);
  assert.equal(result.content[0].text, 'User answered: ["C++"]');
});

test("multi-choice Escape from native custom input restores earlier choices", async () => {
  const f = fixture({ selects: [0, -3, -2], inputs: [undefined] });
  expectStatus(await f.run({ question: "Which?", options: ["A", "B"], multiSelect: true }), "answered", ["A"]);
});

test("multi-choice empty custom answer is rejected without dropping selection", async () => {
  const f = fixture({ selects: [0, -3, -2], inputs: [""] });
  expectStatus(await f.run({ question: "Which?", options: ["A", "B"], multiSelect: true }), "answered", ["A"]);
  assert.equal(f.calls.notify[0].level, "warning");
});

test("multi-choice cannot submit without one selection", async () => {
  const f = fixture({ selects: [-2, 0, -2] });
  expectStatus(await f.run({ question: "Which?", options: ["A", "B"], multiSelect: true }), "answered", ["A"]);
  assert.equal(f.calls.notify.length, 1);
});

test("multi-choice explicit cancel discards selected answers", async () => {
  const f = fixture({ selects: [0, -1] });
  expectStatus(await f.run({ question: "Which?", options: ["A", "B"], multiSelect: true }), "cancelled");
});

test("multi-choice Escape cancels", async () => {
  const f = fixture({ selects: [undefined] });
  expectStatus(await f.run({ question: "Which?", options: ["A", "B"], multiSelect: true }), "cancelled");
});

test("multi-choice custom Escape returns to picker, where user can cancel", async () => {
  const f = fixture({ selects: [-3, -1], inputs: [undefined] });
  expectStatus(await f.run({ question: "Which?", options: ["A", "B"], multiSelect: true }), "cancelled");
});

test("multi-choice bogus selection returns unavailable, not an arbitrary choice", async () => {
  const f = fixture({ selects: ["unknown"] });
  expectStatus(await f.run({ question: "Which?", options: ["A", "B"], multiSelect: true }), "unavailable");
});

test("RPC can use native select and input; no custom TUI is required", async () => {
  const f = fixture({ mode: "rpc", selects: [0, -2] });
  expectStatus(await f.run({ question: "Which?", options: ["A", "B"], multiSelect: true }), "answered", ["A"]);
  assert.equal(f.calls.select.length, 2);
});

for (const mode of ["json", "print"]) {
  test(mode + " mode returns unavailable without opening dialogs", async () => {
    const f = fixture({ mode });
    expectStatus(await f.run({ question: "A?" }), "unavailable");
    assert.equal(f.calls.input.length, 0);
  });
}

test("no UI returns unavailable even in TUI mode", async () => {
  const f = fixture({ hasUI: false });
  expectStatus(await f.run({ question: "A?" }), "unavailable");
});

test("UI exceptions return unavailable instead of crashing the task", async () => {
  const f = fixture({ inputImpl: () => { throw new Error("socket disconnected"); } });
  const r = await f.run({ question: "A?" });
  expectStatus(r, "unavailable");
  assert.equal(r.details.reason, "ui_failure");
});

test("aborted before execution never calls UI", async () => {
  const f = fixture();
  const controller = new AbortController();
  controller.abort();
  expectStatus(await f.run({ question: "A?" }, controller.signal), "cancelled");
  assert.equal(f.calls.input.length, 0);
});

test("abort during open dialog prevents a stale answer being accepted", async () => {
  const controller = new AbortController();
  const f = fixture({ inputImpl: async () => { controller.abort(); return "stale"; } });
  expectStatus(await f.run({ question: "A?" }, controller.signal), "cancelled");
});

test("signal passed into native UI calls", async () => {
  const controller = new AbortController();
  const f = fixture({ selects: [0] });
  expectStatus(await f.run({ question: "A?", options: ["X", "Y"] }, controller.signal), "answered", ["X"]);
  assert.equal(f.calls.select[0].opts.signal, controller.signal);
});

for (const args of [
  { question: " " },
  { question: "?", options: ["only"] },
  { question: "?", options: ["a", " a "] },
  { question: "?", options: ["a", ""] },
  { question: "?", options: ["a", "b"], multiSelect: "yes" },
  { question: "?", multiSelect: true },
  { question: "?", options: [] },
  { question: "?", options: Array(9).fill("a") },
  { question: "x".repeat(501) }
]) {
  test("invalid arguments rejected without showing UI: " + JSON.stringify(args).slice(0, 65), async () => {
    const f = fixture();
    const result = await f.run(args);
    expectStatus(result, "invalid");
    assert.equal(result.isError, true);
    assert.equal(f.calls.select.length + f.calls.input.length, 0);
  });
}

test("two concurrent calls never show overlapping dialogs", async () => {
  let resolveFirst;
  let active = 0;
  let maxActive = 0;
  let count = 0;
  const f = fixture({ inputImpl: async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    count++;
    if (count === 1) await new Promise(resolve => { resolveFirst = resolve; });
    active--;
    return "answer";
  } });
  const first = f.run({ question: "A?" });
  await new Promise(resolve => setImmediate(resolve));
  const second = f.run({ question: "B?" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count, 1);
  resolveFirst();
  const [a, b] = await Promise.all([first, second]);
  expectStatus(a, "answered", ["answer"]);
  expectStatus(b, "answered", ["answer"]);
  assert.equal(maxActive, 1);
});

test("aborted queued call resolves before first dialog closes; later requests still proceed", async () => {
  let resolveFirst;
  let count = 0;
  const f = fixture({ inputImpl: async () => {
    count++;
    if (count === 1) await new Promise(resolve => { resolveFirst = resolve; });
    return "ok";
  } });
  const first = f.run({ question: "A?" });
  await new Promise(resolve => setImmediate(resolve));
  const controller = new AbortController();
  const second = f.run({ question: "B?" }, controller.signal);
  controller.abort();
  const cancelled = await Promise.race([
    second,
    new Promise((_resolve, reject) => setTimeout(() => reject(new Error("queued abort did not resolve")), 300))
  ]);
  expectStatus(cancelled, "cancelled");
  assert.equal(count, 1);
  const third = f.run({ question: "C?" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count, 1);
  resolveFirst();
  const [a, c] = await Promise.all([first, third]);
  expectStatus(a, "answered", ["ok"]);
  expectStatus(c, "answered", ["ok"]);
  assert.equal(count, 2);
});
