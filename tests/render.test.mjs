import test from "node:test";
import assert from "node:assert/strict";
import registerAskUser from "../index.ts";
import { stripTerminalSequences } from "@earendil-works/pi-tui";

function setup() {
  let tool;
  registerAskUser({ registerTool(t) { tool = t; } });
  const theme = { fg(_color, value) { return value; } };
  const renderCall = (args, expanded = false) =>
    stripTerminalSequences(tool.renderCall(args, theme, { expanded }).render(120).join("\n"));
  const renderResult = (details, text = "User answered: []") =>
    stripTerminalSequences(tool.renderResult(
      { content: [{ type: "text", text }], details },
      { expanded: false, isPartial: false },
      theme, {}
    ).render(120).join("\n"));
  return { tool, renderCall, renderResult };
}

test("self-renderers are registered on the Pi tool instead of relying on generic renderer", () => {
  const { tool } = setup();
  assert.equal(typeof tool.renderCall, "function");
  assert.equal(typeof tool.renderResult, "function");
  assert.equal(tool.promptSnippet, undefined);
  assert.equal(tool.promptGuidelines, undefined);
});

test("question call rendering shows question and expands options", () => {
  const { renderCall } = setup();
  const args = { question: "使用哪种数据库？", options: ["PostgreSQL", "MySQL", "SQLite"] };
  assert.match(renderCall(args), /使用哪种数据库/);
  assert.doesNotMatch(renderCall(args), /PostgreSQL/);
  assert.match(renderCall(args, true), /PostgreSQL/);
  assert.match(renderCall(args, true), /SQLite/);
});

test("result shows selected SQLite rather than (no answer)", () => {
  const { renderResult } = setup();
  const output = renderResult({
    status: "answered", question: "数据库？", mode: "single", answers: ["SQLite"]
  });
  assert.match(output, /Selected: SQLite/);
  assert.doesNotMatch(output, /no answer/i);
});

test("result shows multi-selected languages instead of (no answer)", () => {
  const { renderResult } = setup();
  const output = renderResult({
    status: "answered", question: "选择语言？", mode: "multi", answers: ["Python", "TypeScript"]
  });
  assert.match(output, /Selected: Python, TypeScript/);
  assert.doesNotMatch(output, /no answer/i);
});

test("result shows explicit cancellation without misreporting a choice", () => {
  const { renderResult } = setup();
  const output = renderResult({ status: "cancelled", question: "语言？", mode: "multi", answers: [] });
  assert.match(output, /Cancelled/);
  assert.doesNotMatch(output, /Selected:/);
});

test("result shows unavailable and invalid states", () => {
  const { renderResult } = setup();
  assert.match(renderResult({ status: "unavailable", question: "Q?", mode: "text", answers: [] }), /Unavailable/);
  assert.match(renderResult({ status: "invalid", question: "Q?", mode: "text", answers: [] }), /Invalid/);
});

test("old session results without details still show original model-facing text", () => {
  const { renderResult } = setup();
  assert.match(renderResult(undefined, 'User answered: ["SQLite"]'), /SQLite/);
});

test("terminal control bytes are not rendered from user or model question", () => {
  const { renderCall, renderResult } = setup();
  const output = renderCall({ question: "Bad\x1b[2J\nQuestion", options: ["A", "B"] }, true);
  assert.doesNotMatch(output, /\x1b/);
  const answer = renderResult({ status: "answered", question: "Q?", mode: "text", answers: ["safe\x1b[2J"] });
  assert.match(answer, /safe/);
  assert.doesNotMatch(answer, /\x1b/);
});
