import test from "node:test";
import assert from "node:assert/strict";
import registerAskUser from "../index.ts";

// The CC compatibility contract is based on minuque/pi-cc-extensions:
// extensions/renderer/tool/ask-user-question.ts (askUserAnswers / askUserAnswerText).
// This is a contract test, not an execution of the installed third-party UI.
function harness({ choices = [], input } = {}) {
  let tool;
  registerAskUser({ registerTool(definition) { tool = definition; } });
  let call = 0;
  const ctx = {
    mode: "rpc", hasUI: true,
    ui: {
      async select(_question, options) {
        const next = choices[call++];
        if (next === "submit") return options.at(-2);
        if (next === "other") return options.find(x => x === "✎ 自定义");
        return next === undefined ? undefined : options[next];
      },
      async input() { return input; },
      notify() {}
    }
  };
  return { tool, run: (params) => tool.execute("cc-contract", params, undefined, undefined, ctx) };
}

// Mirrors the field reads used by CC UI, not its ANSI/TUI layout.
function ccAnswerText(answer) {
  return answer.kind === "multi"
    ? answer.selected.map(s => s.trim()).filter(Boolean).join(", ")
    : answer.answer?.trim() || "(no answer)";
}

function ccSummary(result) {
  return result.details.answers
    .map(record => record.question + " -> " + ccAnswerText(record))
    .join("\n");
}

test("CC protocol: multi-choice is ONE answered question, not two unanswered questions", async () => {
  const f = harness({ choices: [0, 1, "submit"] });
  const result = await f.run({
    question: "选择编程语言？",
    options: ["Python", "TypeScript", "Go"],
    multiSelect: true
  });
  assert.deepEqual(result.details.answers, [{
    questionIndex: 0,
    question: "选择编程语言？",
    kind: "multi",
    answer: null,
    selected: ["Python", "TypeScript"]
  }]);
  assert.equal(result.details.status, "answered");
  assert.equal(result.details.cancelled, false);
  assert.equal(ccSummary(result), "选择编程语言？ -> Python, TypeScript");
  assert.equal(result.content[0].text, 'User answered: ["Python","TypeScript"]');
});

test("CC protocol: multi custom answer replaces selected options without changing details shape", async () => {
  const result = await harness({ choices: [0, "other"], input: "只要 Rust" }).run({
    question: "选择语言？", options: ["Python", "TypeScript"], multiSelect: true
  });
  assert.deepEqual(result.details.answers, [{
    questionIndex: 0, question: "选择语言？", kind: "multi",
    answer: null, selected: ["只要 Rust"]
  }]);
  assert.equal(ccSummary(result), "选择语言？ -> 只要 Rust");
  assert.equal(result.content[0].text, 'User answered: ["只要 Rust"]');
});

test("CC protocol: ordinary single-choice supplies the answer field", async () => {
  const result = await harness({ choices: [2] }).run({
    question: "选择数据库？",
    options: ["PostgreSQL", "MySQL", "SQLite"]
  });
  assert.deepEqual(result.details.answers, [{
    questionIndex: 0, question: "选择数据库？", kind: "option", answer: "SQLite"
  }]);
  assert.equal(ccSummary(result), "选择数据库？ -> SQLite");
  assert.equal(result.content[0].text, 'User answered: ["SQLite"]');
});

test("CC protocol: 'Other' in single-choice uses kind=custom", async () => {
  const result = await harness({ choices: ["other"], input: "MongoDB" }).run({
    question: "选择数据库？", options: ["PostgreSQL", "SQLite"]
  });
  assert.deepEqual(result.details.answers, [{
    questionIndex: 0, question: "选择数据库？", kind: "custom", answer: "MongoDB"
  }]);
  assert.equal(ccSummary(result), "选择数据库？ -> MongoDB");
});

test("CC protocol: free-text uses kind=custom and a nonempty answer", async () => {
  const result = await harness({ input: "  FastAPI  " }).run({ question: "框架？" });
  assert.deepEqual(result.details.answers, [{
    questionIndex: 0, question: "框架？", kind: "custom", answer: "FastAPI"
  }]);
  assert.equal(ccSummary(result), "框架？ -> FastAPI");
});

test("CC protocol: cancellation returns empty answers and cancelled=true", async () => {
  const result = await harness({ choices: [undefined] }).run({
    question: "选择数据库？", options: ["PostgreSQL", "SQLite"]
  });
  assert.equal(result.details.status, "cancelled");
  assert.equal(result.details.cancelled, true);
  assert.deepEqual(result.details.answers, []);
  assert.match(result.content[0].text, /Do not assume an answer/);
});

test("CC protocol: invalid input is not mistaken for a valid response", async () => {
  const result = await harness().run({ question: "  " });
  assert.equal(result.details.status, "invalid");
  assert.equal(result.details.cancelled, true);
  assert.deepEqual(result.details.answers, []);
  assert.equal(result.isError, true);
});

test("CC protocol: model-visible tool schema remains three keys", () => {
  const { tool } = harness();
  assert.deepEqual(Object.keys(tool.parameters.properties), ["question", "options", "multiSelect"]);
  assert.equal(tool.promptSnippet, undefined);
  assert.equal(tool.promptGuidelines, undefined);
});
