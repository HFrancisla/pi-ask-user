import test from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import registerAskUser from "../index.ts";

const UP = "\x1b[A";
const DOWN = "\x1b[B";
const SPACE = " ";
const ENTER = "\r";
const ESC = "\x1b";

const defaultKeybindings = {
  matches(data, action) {
    return {
      "tui.select.up": UP,
      "tui.select.down": DOWN,
      "tui.select.confirm": ENTER,
      "tui.select.cancel": ESC,
      "tui.input.submit": ENTER
    }[action] === data;
  },
  getKeys(action) {
    const key = {
      "tui.select.up": "up",
      "tui.select.down": "down",
      "tui.select.confirm": "enter",
      "tui.select.cancel": "escape",
      "tui.input.submit": "enter"
    }[action];
    return key ? [key] : [];
  }
};

function selectedValues(result) {
  return result.details.answers;
}

function tuiFixture({ inputs = [], keys = [], onOpen, mode = "tui", colorize = false, keybindings = defaultKeybindings } = {}) {
  let tool;
  registerAskUser({ registerTool(t) { tool = t; } });
  let index = 0;
  const calls = { renders: [], input: [], custom: 0, native: 0 };
  const ctx = {
    mode, hasUI: true,
    ui: {
      custom(factory) {
        calls.custom++;
        return new Promise(resolve => {
          const component = factory({ requestRender() {} }, {
            fg: (name, str) => colorize && name === "dim" ? "\x1b[2m" + str + "\x1b[22m" : str
          }, keybindings, resolve);
          const renderWidths = () => {
            for (const width of [80, 17, 5, 92]) {
              component.invalidate();
              const lines = component.render(width);
              assert.ok(lines.every(line => visibleWidth(line) <= width), "render exceeds width " + width);
              calls.renders.push({ width, lines });
            }
          };
          renderWidths();
          if (onOpen) onOpen(component);
          for (const key of keys) {
            component.handleInput(key);
            renderWidths(); // Repaint after every key, including editing and resize.
          }
        });
      },
      async select(_question, choices) {
        calls.native++;
        return calls.native === 1 ? choices[0] : undefined;
      },
      async input(title) {
        calls.input.push(title);
        return inputs[index++];
      },
      notify() {}
    }
  };
  return { calls, run: (params, signal) => tool.execute("tui", params, signal, undefined, ctx) };
}

test("multi-choice Space toggles and Enter submits from the current option", async () => {
  const f = tuiFixture({ keys: [SPACE, DOWN, SPACE, ENTER] });
  const result = await f.run({ question: "选择语言", options: ["Python", "Rust"], multiSelect: true });
  assert.equal(result.details.status, "answered");
  assert.deepEqual(selectedValues(result), ["Python", "Rust"]);
  assert.equal(f.calls.custom, 1);
  assert.equal(f.calls.native, 0);
  assert.equal(f.calls.input.length, 0);
});

test("single choice: focusing custom dims presets before typing, moving away restores them", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, UP, ENTER], colorize: true });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["PostgreSQL"]);
  const frames = f.calls.renders.filter(({ width }) => width === 80);
  const focused = frames[2];
  const restored = frames[3];
  assert.ok(focused.lines.some(line => line.includes("\x1b[2m( ) 1. SQLite\x1b[22m")));
  assert.ok(focused.lines.some(line => line.includes("\x1b[2m( ) 2. PostgreSQL\x1b[22m")));
  assert.ok(focused.lines.some(line => line.includes("❯ (●) ✎ 自定义")));
  assert.ok(restored.lines.some(line => line.includes("❯ (●) 2. PostgreSQL")));
  assert.ok(restored.lines.some(line => line.includes("  ( ) 1. SQLite")));
  assert.ok(restored.lines.every(line => !line.includes("\x1b[2m( ) 1. SQLite")));
});

test("multi choice: focusing custom dims presets while preserving checked options", async () => {
  const f = tuiFixture({ keys: [SPACE, DOWN, DOWN, UP, ENTER], colorize: true });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Python"]);
  const frames = f.calls.renders.filter(({ width }) => width === 80);
  const focused = frames[3];
  const restored = frames[4];
  assert.ok(focused.lines.some(line => line.includes("\x1b[2m[x] 1. Python\x1b[22m")));
  assert.ok(focused.lines.some(line => line.includes("\x1b[2m[ ] 2. Go\x1b[22m")));
  assert.ok(focused.lines.some(line => line.includes("❯ [ ] ✎ 自定义")));
  assert.ok(restored.lines.some(line => line.includes("  [x] 1. Python")));
  assert.ok(restored.lines.every(line => !line.includes("\x1b[2m[x] 1. Python")));
});

test("model-supplied self-fill option is deduplicated against the built-in custom input", async () => {
  const items = [
    "人类首张黑洞照片（2019）", "引力波直接探测（2015）", "希格斯玻色子（2012）",
    "中微子振荡（1998）", "JWST 首批全彩图像（2022）",
    "AlphaGo 战胜李世石（2016）", "mRNA 疫苗获批（2020）",
    "以上都不算，我自己填"
  ];
  const f = tuiFixture({ keys: [SPACE, ENTER] });
  const result = await f.run({ question: "印象最深的科学成果？", options: items, multiSelect: true });
  assert.deepEqual(selectedValues(result), [items[0]]);
  const initial = f.calls.renders.find(({ width }) => width === 80);
  assert.ok(initial);
  assert.equal(initial.lines.filter(line => line.includes("✎ 自定义")).length, 1);
  assert.ok(initial.lines.every(line => !line.includes("以上都不算，我自己填")));
  assert.ok(initial.lines.some(line => line.includes("7. mRNA 疫苗获批")));
  assert.ok(initial.lines.every(line => !line.includes("8. ")));
});

test("both single and multi show only one footer rather than repeated operational hints", async () => {
  for (const mode of ["single", "multi"]) {
    const f = tuiFixture({ keys: mode === "multi" ? [SPACE, DOWN, DOWN, ENTER] : [DOWN, DOWN, ENTER, "Rust", ENTER] });
    const result = await f.run({ question: "哪一种？", options: ["A", "B"], multiSelect: mode === "multi" });
    assert.equal(result.details.status, "answered");
    for (const { lines } of f.calls.renders) {
      assert.ok(lines.every(line => !line.includes("直接输入文字编辑")));
      assert.ok(lines.every(line => !line.includes("空格勾选，Enter 提交")));
      assert.ok(lines.every(line => !line.includes("Esc 取消")));
      assert.ok(lines.every(line => !line.includes("[编辑中]")));
      assert.equal(lines.filter(line => line.includes("↑↓ 移动")).length <= 1, true);
    }
  }
});

test("multi-choice custom answer is typed inline without opening a second input", async () => {
  const f = tuiFixture({
    keys: [DOWN, DOWN, "Python + Go", ENTER]
  });
  const result = await f.run({ question: "需要什么？", options: ["A", "B"], multiSelect: true });
  assert.equal(result.details.status, "answered");
  assert.deepEqual(selectedValues(result), ["Python + Go"]);
  assert.equal(f.calls.custom, 1);
  assert.equal(f.calls.input.length, 0);
  assert.equal(f.calls.native, 0);
  assert.ok(f.calls.renders.some(({ lines }) => lines.some(line => line.includes("Python + Go"))));
});

test("multi-choice custom input edits in place on the option row without adding a line", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "Rust", ENTER] });
  const result = await f.run({ question: "需要什么？", options: ["A", "B"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Rust"]);
  const initialFrame = f.calls.renders.find(({ width }) => width === 80);
  const editingFrame = f.calls.renders.find(({ width, lines }) =>
    width === 80 && lines.some(line => line.includes("❯ [x] ✎ 自定义: Rust")));
  assert.ok(editingFrame, "expected a frame with the inline editor active");
  assert.equal(editingFrame.lines.length, initialFrame.lines.length,
    "editing custom text must not insert a separate input row");
  assert.equal(editingFrame.lines.filter(line => line.includes("Rust")).length, 1,
    "the draft must only appear on one row");
  assert.ok(editingFrame.lines.some(line =>
    line.includes("❯ [x] ✎ 自定义: Rust")),
  "the active custom choice must contain the live inline input");
  assert.ok(editingFrame.lines.every(line => !line.includes("  > Rust")));
});

test("single-choice custom input stays on highlighted row including Unicode and spaces", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "你好", SPACE, "Rust", ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"] });
  assert.deepEqual(selectedValues(result), ["你好 Rust"]);
  const initialFrame = f.calls.renders.find(({ width }) => width === 80);
  const editingFrame = f.calls.renders.find(({ width, lines }) =>
    width === 80 && lines.some(line => line.includes("❯ (●) ✎ 自定义: 你好 Rust")));
  assert.ok(editingFrame);
  assert.equal(editingFrame.lines.length, initialFrame.lines.length);
  assert.equal(editingFrame.lines.filter(line => line.includes("你好 Rust")).length, 1);
});

test("single-choice custom row uses the same radio indicators as ordinary options", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "Rust", UP, ENTER] });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["PostgreSQL"]);
  const frames = f.calls.renders.filter(frame => frame.width === 80);
  assert.ok(frames[0].lines.some(line => line.includes("( ) ✎ 自定义")),
    "unfocused custom row should have an empty radio");
  assert.ok(frames.some(({ lines }) => lines.some(line =>
    line.includes("❯ (●) ✎ 自定义") && !line.includes(":"))),
  "highlighted custom row should have the same filled radio as a highlighted option");
  assert.ok(frames.some(({ lines }) => lines.some(line =>
    line.includes("❯ (●) ✎ 自定义: Rust"))),
  "the radio should remain visible while typing");
  assert.ok(frames.some(({ lines }) => lines.some(line =>
    line.includes("❯ (●) 2. PostgreSQL"))),
  "ordinary option radio must keep working when navigating back");
});

test("single choice: returning to an existing custom answer instantly restores bright editable text", async () => {
  const f = tuiFixture({
    keys: [DOWN, DOWN, "都可以吗", UP, DOWN, "！", ENTER],
    colorize: true
  });
  const result = await f.run({ question: "倾向哪项？", options: ["选项 A", "选项 B"] });
  assert.deepEqual(selectedValues(result), ["都可以吗！"]);
  const frames = f.calls.renders.filter(frame => frame.width === 80);
  const preview = frames[4].lines.find(line => line.includes("✎ 自定义"));
  const editor = frames[5].lines.find(line => line.includes("❯ (●) ✎ 自定义"));
  assert.ok(preview?.includes(": 都可以吗") && preview.includes("\x1b[2m"),
    "text should be dim only while another option is active");
  assert.ok(editor?.includes("❯ (●) ✎ 自定义: 都可以吗"), "revisiting custom must immediately render the live input");
  assert.ok(!editor.includes("\x1b[2m: 都可以吗"), "restored input must be bright");
  assert.ok(!editor.includes("[编辑中]") && !editor.includes("草稿:"));
  assert.equal(frames[4].lines.length, frames[5].lines.length,
    "moving the cursor must not add another input row");
});

test("multi choice: returning to custom brightens and reactivates the draft while retaining checkmarks", async () => {
  const f = tuiFixture({
    keys: [SPACE, DOWN, DOWN, "Rust", UP, DOWN, "Go", ENTER],
    colorize: true
  });
  const result = await f.run({ question: "语言？", options: ["Python", "TypeScript"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["RustGo"]);
  const frames = f.calls.renders.filter(frame => frame.width === 80);
  const preview = frames[5].lines.find(line => line.includes("[ ] ✎ 自定义"));
  const editor = frames[6].lines.find(line => line.includes("❯ [x] ✎ 自定义"));
  assert.ok(preview?.includes(": Rust") && preview.includes("\x1b[2m"));
  assert.ok(editor?.includes("❯ [x] ✎ 自定义: Rust"));
  assert.ok(!editor.includes("\x1b[2m: Rust"));
  assert.ok(frames[5].lines.some(line => line.includes("[x] 1. Python")),
    "previously checked presets must be retained while another option is active");
  assert.ok(frames[6].lines.some(line => line.includes("[ ] 1. Python")),
    "returning to custom must temporarily supersede checked presets");
});

test("Enter after revisiting a custom draft submits it immediately in single and multi choice", async () => {
  for (const multiSelect of [false, true]) {
    const f = tuiFixture({ keys: [DOWN, DOWN, "你好", UP, DOWN, ENTER] });
    const result = await f.run({ question: "回答？", options: ["A", "B"], multiSelect });
    assert.deepEqual(selectedValues(result), ["你好"]);
    const frames = f.calls.renders.filter(frame => frame.width === 80);
    const revisited = frames[5].lines.find(line => line.includes("❯") && line.includes("✎ 自定义"));
    assert.ok(revisited?.includes("✎ 自定义: 你好"),
      "revisiting must resume editing without an extra Enter");
  }
});

test("editing long custom text at narrow widths stays within one option row", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "很长的自定义回答".repeat(20), ENTER] });
  const result = await f.run({ question: "问题？", options: ["A", "B"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["很长的自定义回答".repeat(20)]);
  const initial = f.calls.renders.slice(0, 4);
  // Each simulated key rerenders 80/17/5/92 columns, and the third key begins editing.
  const editingFrames = f.calls.renders.slice(12, 16);
  for (const width of [5, 17]) {
    const editing = editingFrames.find(frame => frame.width === width);
    assert.ok(editing, "missing editing frame for width " + width);
    const before = initial.find(frame => frame.width === width);
    assert.equal(editing.lines.length, before.lines.length);
  }
});

test("multi-choice custom text overrides previously checked options", async () => {
  const f = tuiFixture({ keys: [SPACE, DOWN, DOWN, "Rust", ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "TypeScript"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Rust"]);
  assert.equal(result.content[0].text, 'User answered: ["Rust"]');
  assert.equal(f.calls.custom, 1);
  assert.equal(f.calls.input.length, 0);
  const duringCustom = f.calls.renders.find(({ lines }) =>
    lines.some(line => line.includes("[x] ✎ 自定义")) &&
    lines.some(line => line.includes("Rust")));
  assert.ok(duringCustom, "custom text should have its own checked marker");
  assert.ok(duringCustom.lines.some(line => line.includes("[ ] 1. Python")),
    "previously checked option should not appear selected during custom override");
});

test("multi-choice Enter submits selected options even when another unchecked row is highlighted", async () => {
  const f = tuiFixture({ keys: [SPACE, DOWN, ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Python"]);
});

test("multi-choice Enter submits selected options when custom row is highlighted but empty", async () => {
  const f = tuiFixture({ keys: [SPACE, DOWN, DOWN, ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Python"]);
});

test("single-choice option opens one inline picker and returns choice", async () => {
  const f = tuiFixture({ keys: [DOWN, ENTER] });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["PostgreSQL"]);
  assert.equal(f.calls.custom, 1);
  assert.equal(f.calls.native, 0);
});

test("single-choice Space on a preset option does nothing; only Enter submits", async () => {
  const f = tuiFixture({ keys: [SPACE, DOWN, SPACE, ENTER] });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["PostgreSQL"]);
});

test("single-choice Space on custom row does nothing and does not enter editor", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, SPACE, UP, ENTER] });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["PostgreSQL"]);
});

test("single-choice editor still accepts literal spaces in custom text", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "Mongo", SPACE, "DB", ENTER] });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["Mongo DB"]);
});

test("single-choice custom answer is typed inline", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "  MongoDB  ", ENTER] });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["MongoDB"]);
  assert.equal(f.calls.custom, 1);
  assert.equal(f.calls.input.length, 0);
});

test("selection and input submission honor Pi keybinding overrides", async () => {
  const bindings = {
    matches(data, action) {
      return {
        "tui.select.up": "k",
        "tui.select.down": "j",
        "tui.select.confirm": "l",
        "tui.select.cancel": "q",
        "tui.input.submit": "s"
      }[action] === data;
    },
    getKeys(action) {
      const key = {
        "tui.select.up": "k",
        "tui.select.down": "j",
        "tui.select.confirm": "l",
        "tui.select.cancel": "q",
        "tui.input.submit": "s"
      }[action];
      return key ? [key] : [];
    }
  };

  const choice = tuiFixture({ keys: ["j", "l"], keybindings: bindings });
  assert.deepEqual(
    selectedValues(await choice.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] })),
    ["PostgreSQL"]
  );
  assert.ok(choice.calls.renders.some(({ lines }) =>
    lines.some(line => line.includes("k/j 移动") && line.includes("l 选择"))));

  const custom = tuiFixture({ keys: ["j", "j", "l", "Rust", "s"], keybindings: bindings });
  assert.deepEqual(
    selectedValues(await custom.run({ question: "语言？", options: ["Python", "Go"] })),
    ["Rust"]
  );
});

test("single choice: Up from empty custom editor moves immediately to preceding option", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, ENTER, UP, ENTER] });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["PostgreSQL"]);
  assert.equal(f.calls.custom, 1);
});

test("single choice: Down from empty custom editor returns to selection mode", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, ENTER, DOWN, UP, ENTER] });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["PostgreSQL"]);
});

test("single choice: clearing custom input restores Up/Down navigation", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "Rust", "\x15", UP, ENTER] });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["PostgreSQL"]);
});

test("single choice: Up always moves away from custom text even when nonempty", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "MongoDB", UP, ENTER] });
  const result = await f.run({ question: "数据库？", options: ["SQLite", "PostgreSQL"] });
  assert.deepEqual(selectedValues(result), ["PostgreSQL"]);
});

test("inline editor accepts Chinese text and cursor/backspace keys", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "中文X", "\x7f", "方案", ENTER] });
  const result = await f.run({ question: "命名？", options: ["A", "B"] });
  assert.deepEqual(selectedValues(result), ["中文方案"]);
});

test("single inline custom cannot submit an empty string", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, ENTER, ENTER, "SQLite2", ENTER] });
  const result = await f.run({ question: "数据库？", options: ["A", "B"] });
  assert.deepEqual(selectedValues(result), ["SQLite2"]);
});

test("Space on custom row opens editor without inserting whitespace", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, SPACE, "Rust", ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Rust"]);
});

test("single custom answer accepts bracketed paste on the first key", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "\x1b[200~你好 Rust\x1b[201~", ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"] });
  assert.deepEqual(selectedValues(result), ["你好 Rust"]);
});

test("single custom answer accepts first printable Kitty CSI-u key", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "\x1b[114u", "ust", ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"] });
  assert.deepEqual(selectedValues(result), ["rust"]);
});

test("multi-choice Up restores previous checkmarks and ignores inactive custom draft on submit", async () => {
  const f = tuiFixture({
    keys: [SPACE, DOWN, DOWN, "自定义方案", UP, ENTER]
  });
  const result = await f.run({ question: "需要什么？", options: ["A", "B"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["A"]);
  assert.equal(f.calls.input.length, 0);
  assert.ok(f.calls.renders.some(({ lines }) =>
    lines.some(line => line.includes("[ ] ✎ 自定义") && line.includes("自定义方案"))),
  "after moving away the draft should remain visible but unchecked");
  assert.ok(f.calls.renders.some(({ lines }) => lines.some(line => line.includes("[x] 1. A"))),
    "option checkbox should be restored");
});

test("inline draft can be edited after leaving the input row", async () => {
  const f = tuiFixture({
    keys: [DOWN, DOWN, "Rust", UP, DOWN, SPACE, "\x15", "Go", ENTER]
  });
  const result = await f.run({ question: "需要什么？", options: ["A", "B"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Go"]);
});

test("re-entering custom editor after Up/Down overrides previous checkmarks again", async () => {
  const f = tuiFixture({
    keys: [SPACE, DOWN, DOWN, "Rust", UP, DOWN, SPACE, "\x15", "Go", ENTER]
  });
  const result = await f.run({ question: "语言？", options: ["Python", "TypeScript"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Go"]);
});

test("custom editing must not submit earlier checkmarks when the custom answer is empty", async () => {
  const f = tuiFixture({
    keys: [SPACE, DOWN, DOWN, SPACE, ENTER, "Rust", ENTER]
  });
  const result = await f.run({ question: "语言？", options: ["Python", "TypeScript"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Rust"]);
});

test("multi choice: Up from empty custom editor returns to options and keeps checkmarks", async () => {
  const f = tuiFixture({ keys: [SPACE, DOWN, DOWN, SPACE, UP, SPACE, ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Python", "Go"]);
});

test("multi choice: Down at the bottom does not move or discard editing state", async () => {
  const f = tuiFixture({ keys: [SPACE, DOWN, DOWN, SPACE, DOWN, UP, SPACE, ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Python", "Go"]);
});

test("multi choice: arrow navigation works again after clearing custom text", async () => {
  const f = tuiFixture({ keys: [SPACE, DOWN, DOWN, "Rust", "\x15", UP, ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Python"]);
});

test("multi choice: Up with nonempty custom answer restores earlier checkmarks", async () => {
  const f = tuiFixture({ keys: [SPACE, DOWN, DOWN, "Rust", UP, ENTER] });
  const result = await f.run({ question: "语言？", options: ["Python", "Go"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Python"]);
});

test("custom draft can be cleared and Up recovers option selection", async () => {
  const f = tuiFixture({
    keys: [SPACE, DOWN, DOWN, "Rust", "\x15", UP, ENTER]
  });
  const result = await f.run({ question: "语言？", options: ["Python", "TypeScript"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["Python"]);
});

test("multi-choice Escape at picker level cancels the full question", async () => {
  const f = tuiFixture({ keys: [SPACE, ESC] });
  const result = await f.run({ question: "需要什么？", options: ["A", "B"], multiSelect: true });
  assert.equal(result.details.status, "cancelled");
  assert.deepEqual(result.details.answers, []);
});

test("multi-choice supports deselecting items", async () => {
  const f = tuiFixture({ keys: [SPACE, SPACE, DOWN, SPACE, ENTER] });
  const result = await f.run({ question: "需要什么？", options: ["A", "B"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["B"]);
});

test("multi-choice blocks empty submit then accepts selection", async () => {
  const f = tuiFixture({ keys: [ENTER, SPACE, ENTER] });
  const result = await f.run({ question: "需要什么？", options: ["A", "B"], multiSelect: true });
  assert.deepEqual(selectedValues(result), ["A"]);
});

test("abort signal dismisses inline custom picker immediately", async () => {
  const controller = new AbortController();
  const f = tuiFixture({ onOpen: () => controller.abort() });
  const result = await f.run({ question: "需要什么？", options: ["A", "B"], multiSelect: true }, controller.signal);
  assert.equal(result.details.status, "cancelled");
  assert.equal(result.details.reason, "aborted");
});

test("single Escape from custom editor cancels the entire question", async () => {
  const f = tuiFixture({ keys: [DOWN, DOWN, "临时", ESC] });
  const result = await f.run({ question: "需要什么？", options: ["A", "B"], multiSelect: true });
  assert.equal(result.details.status, "cancelled");
  assert.deepEqual(result.details.answers, []);
});

test("RPC mode keeps native select/input fallback, not the inline TUI", async () => {
  const f = tuiFixture({ mode: "rpc" });
  const result = await f.run({ question: "需要什么？", options: ["A", "B"], multiSelect: true });
  assert.equal(result.details.status, "cancelled");
  assert.equal(f.calls.custom, 0);
  assert.ok(f.calls.native > 0);
});
