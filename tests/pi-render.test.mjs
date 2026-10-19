import test from "node:test";
import assert from "node:assert/strict";
import registerAskUser from "../index.ts";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { initTheme } from "../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { ToolExecutionComponent } from "../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/tool-execution.js";

initTheme("dark");

function renderTool(question, options, answers, status = "answered") {
  let tool;
  registerAskUser({ registerTool(v) { tool = v; } });
  const args = { question, options };
  const component = new ToolExecutionComponent(
    "ask_user_question", "test", args, {}, tool, { requestRender() {} }, process.cwd()
  );
  component.updateResult({
    content: [{ type: "text", text: status === "answered" ? "User answered: " + JSON.stringify(answers) : "User cancelled the question." }],
    details: {
      status, cancelled: status !== "answered", question,
      mode: answers.length > 1 ? "multi" : "single",
      answers: status === "answered"
        ? [{
            questionIndex: 0, question, kind: answers.length > 1 ? "multi" : "option",
            answer: answers.length > 1 ? null : answers[0],
            ...(answers.length > 1 ? { selected: answers } : {})
          }]
        : []
    }
  }, false);
  return stripTerminalSequences(component.render(120).join("\n"));
}

test("Pi native ToolExecutionComponent displays SQLite in completed tool row", () => {
  const text = renderTool("选择数据库？", ["PostgreSQL", "MySQL", "SQLite"], ["SQLite"]);
  assert.match(text, /选择数据库/);
  assert.match(text, /Selected: SQLite/);
  assert.doesNotMatch(text, /\(no answer\)/);
});

test("Pi native ToolExecutionComponent displays two selected languages", () => {
  const text = renderTool("选择语言？", ["Python", "TypeScript", "Go"], ["Python", "TypeScript"]);
  assert.match(text, /Selected: Python, TypeScript/);
});

test("Pi native ToolExecutionComponent displays cancellation explicitly", () => {
  const text = renderTool("选择语言？", ["Python", "TypeScript", "Go"], [], "cancelled");
  assert.match(text, /Cancelled/);
});
