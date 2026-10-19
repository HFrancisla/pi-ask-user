import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Input, Key, Text, decodeKittyPrintable, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export type AskStatus = "answered" | "cancelled" | "unavailable" | "invalid";
export type AskMode = "text" | "single" | "multi";

/** Compatible with pi-cc-extensions' ask_user_question result renderer. */
export interface AskAnswer {
  questionIndex: number;
  question: string;
  kind: "option" | "custom" | "multi";
  answer: string | null;
  selected?: string[];
}

export interface AskDetails {
  status: AskStatus;
  cancelled: boolean;
  question: string;
  mode: AskMode;
  answers: AskAnswer[];
  reason?: string;
}

export const askParams = Type.Object({
  question: Type.String({ minLength: 1, maxLength: 500, description: "One necessary question." }),
  options: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 120 }), {
    minItems: 2,
    maxItems: 8,
    description: "Choices. Omit for a free-text answer."
  })),
  multiSelect: Type.Optional(Type.Boolean({ description: "Allow several choices." }))
});

type Params = {
  question: string;
  options?: string[];
  multiSelect?: boolean;
};

type AskResult = {
  content: [{ type: "text"; text: string }];
  details: AskDetails;
  isError?: boolean;
};

const OTHER = "✎ 自定义";
const SUBMIT = "✓ 提交选择";
const CANCEL = "✕ 取消提问";

function makeResult(
  status: AskStatus,
  question: string,
  mode: AskMode,
  answers: string[] = [],
  reason?: string,
  kind?: AskAnswer["kind"]
): AskResult {
  let text: string;
  if (status === "answered") {
    text = "User answered: " + JSON.stringify(answers);
  } else if (status === "cancelled") {
    text = "User cancelled the question. Do not assume an answer.";
  } else if (status === "unavailable") {
    text = "User interaction unavailable. Do not assume an answer.";
  } else {
    text = "Invalid question arguments: " + (reason ?? "unknown");
  }
  // Keep the model-facing content short. Only details use the CC/Juicesharp-style
  // one-answer-object-per-question contract (one question per tool call here).
  const answerKind = kind ?? (mode === "multi" ? "multi" : mode === "text" ? "custom" : "option");
  const structuredAnswers: AskAnswer[] = status === "answered" && answers.length > 0 ? [{
    questionIndex: 0,
    question,
    kind: answerKind,
    answer: answerKind === "multi" ? null : answers[0],
    ...(answerKind === "multi" ? { selected: [...answers] } : {})
  }] : [];
  return {
    content: [{ type: "text", text }],
    details: {
      status, cancelled: status !== "answered", question, mode, answers: structuredAnswers,
      ...(reason ? { reason } : {})
    },
    ...(status === "invalid" ? { isError: true } : {})
  };
}

/** Ignore model-supplied "write your own answer" choices: the UI already adds one. */
function isRedundantCustomChoice(option: string): boolean {
  const label = option.trim()
    .replace(/^\d{1,2}[.、)）]\s*/, "")
    .replace(/^[✎\s]+/, "")
    .replace(/\s+/g, "")
    .toLowerCase();
  if (/^(?:其他|其它|自定义(?:回答|输入|填写)?|(?:我)?自己(?:填|填写|输入)|自行(?:填|填写|输入)|other|custom(?:answer|input)?)$/u.test(label))
    return true;
  const other = /^(?:以上.*?不|(?:以上|上述)(?:都|均)?(?:不|无)|都不|均不|全不|没有一个|其他|其它|noneoftheabove|other|somethingelse)/u.test(label);
  const userInput = /(?:(?:自己|自行|我来|手动|请|自定义).{0,4}(?:填|写|输入|回答|补充|注明|描述)|(?:填|写|输入).{0,4}(?:自己|自行)|(?:type|write).{0,8}(?:own|your)|specify)/u.test(label);
  return other && userInput;
}

function cleanParams(params: Params):
  | { ok: true; question: string; options: string[]; mode: AskMode }
  | { ok: false; question: string; mode: AskMode; reason: string } {
  const question = typeof params?.question === "string" ? params.question.trim() : "";
  const raw = params?.options;
  const mode: AskMode = params?.multiSelect ? "multi" : Array.isArray(raw) && raw.length > 0 ? "single" : "text";
  const fail = (reason: string) => ({ ok: false as const, question, mode, reason });
  if (!question || question.length > 500) return fail("question must contain 1–500 characters");
  if (raw !== undefined && !Array.isArray(raw)) return fail("options must be an array");
  if (params?.multiSelect !== undefined && typeof params.multiSelect !== "boolean") return fail("multiSelect must be boolean");
  if (params?.multiSelect && !raw) return fail("multiSelect requires options");
  if (raw !== undefined && (raw.length < 2 || raw.length > 8)) return fail("options must contain 2–8 choices");
  if ((raw ?? []).some(v => typeof v !== "string" || v.trim().length === 0 || v.trim().length > 120))
    return fail("each option must contain 1–120 characters");
  const received = (raw ?? []).map(s => s.trim());
  if (new Set(received).size !== received.length) return fail("duplicate options");
  const options = received.filter(option => !isRedundantCustomChoice(option));
  // If every choice was a duplicate custom-input item, offer free text instead.
  return { ok: true, question, options, mode: options.length ? mode : "text" };
}

function dialogOptions(signal: AbortSignal | undefined) {
  return signal ? { signal } : undefined;
}

interface ChoiceSelection {
  indices: number[];
  custom?: string;
}

/** Ordinary typing (including Kitty keys and bracketed paste) starts the inline editor. */
function isTextInput(data: string): boolean {
  return (data.length > 0 && !/[\x00-\x1f\x7f-\x9f]/u.test(data))
    || data.startsWith("\x1b[200~")
    || decodeKittyPrintable(data) !== undefined;
}

/**
 * A single Pi custom dialog for both single and multi-choice questions.
 * SDK Input provides cursor movement, Unicode and paste handling.
 * RPC/ACP continue using native select/input APIs.
 */
async function askChoiceTui(
  ctx: ExtensionToolContext,
  question: string,
  options: string[],
  mode: "single" | "multi",
  signal: AbortSignal | undefined
): Promise<AskResult> {
  let dismiss: (() => void) | undefined;
  const onAbort = () => { dismiss?.(); };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const selection = await ctx.ui.custom<ChoiceSelection | undefined>((tui, theme, _keys, done) => {
      const checked = new Set<number>();
      const input = new Input({
        prompt: "",
        placeholder: "输入内容",
        placeholderStyle: value => theme.fg("dim", value)
      });
      let cursor = 0;
      let editing = false;
      // The custom draft is retained across arrow-key navigation.
      let answerMode: "options" | "custom" = "options";
      let finished = false;
      let cachedWidth = -1;
      let cachedLines: string[] | undefined;
      const otherIndex = options.length;

      const finish = (value: ChoiceSelection | undefined) => {
        if (finished) return;
        finished = true;
        done(value);
      };
      dismiss = () => finish(undefined);
      if (signal?.aborted) queueMicrotask(onAbort);

      const refresh = () => {
        cachedLines = undefined;
        tui.requestRender();
      };
      const values = (): ChoiceSelection => answerMode === "custom"
        ? { indices: [], custom: input.getValue().trim() || undefined }
        : { indices: Array.from(checked).sort((a, b) => a - b) };
      const submit = () => {
        const picked = values();
        if (picked.indices.length || picked.custom) finish(picked);
        else refresh(); // Empty answers must never be submitted.
      };
      const beginEditing = (data?: string) => {
        editing = true;
        answerMode = "custom";
        input.focused = true;
        if (data !== undefined) input.handleInput(data);
        refresh();
      };

      input.onSubmit = () => submit(); // Enter also submits directly from inline input.
      return {
        render(width: number) {
          if (cachedWidth === width && cachedLines) return cachedLines;
          const w = Math.max(1, width);
          const lines: string[] = [];
          const push = (value: string) => lines.push(truncateToWidth(value, w));
          push(theme.fg("accent", "─".repeat(w)));
          for (const line of wrapTextWithAnsi(theme.fg("text", question), w)) push(line);
          lines.push("");

          for (let i = 0; i < options.length; i++) {
            const marker = mode === "multi"
              ? (answerMode === "options" && checked.has(i) ? "[x]" : "[ ]")
              : (cursor === i ? "(●)" : "( )");
            const label = marker + " " + (i + 1) + ". " + options[i];
            push(cursor === i && !editing
              ? theme.fg("accent", "❯ " + label)
              // A focused custom row visually de-emphasizes presets immediately.
              : "  " + theme.fg(cursor === otherIndex ? "dim" : "text", label));
          }

          const draft = input.getValue().trim();
          const customMark = mode === "multi"
            ? (answerMode === "custom" && draft ? "[x] " : "[ ] ")
            : (cursor === otherIndex ? "(●) " : "( ) ");
          if (editing) {
            // Draw Input in the custom option row itself, preserving Pi's cursor/IME
            // handling. Color alone distinguishes live input from an inactive draft.
            const prefix = "❯ " + customMark + OTHER + ": ";
            const compactPrefix = w > visibleWidth(prefix) ? prefix : (w > 2 ? "❯ " : "");
            const fieldWidth = Math.max(1, w - visibleWidth(compactPrefix));
            push(theme.fg("accent", compactPrefix) + input.render(fieldWidth)[0]);
          } else {
            const focused = cursor === otherIndex;
            const label = (focused ? "❯ " : "  ") + customMark + OTHER;
            // Render the preserved text dimly, without extra mode labels.
            const preview = draft ? ": " + safeDisplay(draft) : "";
            push(theme.fg(focused ? "accent" : "dim", label) +
              (preview ? theme.fg("dim", preview) : ""));
          }
          lines.push("");
          push(theme.fg("dim", editing
            ? "↑↓ 移动  Enter 提交"
            : mode === "multi"
              ? "↑↓ 移动  Space 勾选  Enter 提交"
              : "↑↓ 移动  Enter 选择"));
          push(theme.fg("accent", "─".repeat(w)));

          cachedWidth = width;
          cachedLines = lines;
          return lines;
        },
        invalidate() {
          cachedLines = undefined;
          input.invalidate();
        },
        handleInput(data: string) {
          if (finished) return;
          if (matchesKey(data, Key.escape)) { finish(undefined); return; }
          if (matchesKey(data, Key.up) || matchesKey(data, Key.down)) {
            const next = matchesKey(data, Key.up)
              ? Math.max(0, cursor - 1)
              : Math.min(otherIndex, cursor + 1);
            if (next !== cursor) {
              cursor = next;
              if (cursor === otherIndex && input.getValue().trim()) {
                // Returning to an existing custom answer immediately restores
                // the live input and its bright text/cursor, without another Enter.
                beginEditing();
              } else {
                editing = false;
                answerMode = "options";
                input.focused = false;
                refresh();
              }
            }
            return;
          }
          if (editing) {
            input.handleInput(data);
            refresh();
            return;
          }
          if (cursor === otherIndex && !matchesKey(data, Key.space) &&
            (isTextInput(data) || (input.getValue() && matchesKey(data, Key.backspace)))) {
            // Hand off the very first character instead of requiring Enter to start typing.
            beginEditing(data);
            return;
          }
          if (matchesKey(data, Key.enter)) {
            if (mode === "single" && cursor < otherIndex) finish({ indices: [cursor] });
            else if (values().indices.length || values().custom) submit();
            else if (cursor === otherIndex) beginEditing();
            else refresh();
            return;
          }
          if (matchesKey(data, Key.space)) {
            if (mode === "single") return; // Single-choice: only Enter can confirm.
            if (cursor < options.length) {
              if (checked.has(cursor)) checked.delete(cursor);
              else checked.add(cursor);
            } else if (cursor === otherIndex) {
              beginEditing(); // Space on the custom row opens the input without adding a space.
            }
            refresh();
          }
        }
      };
    });

    if (signal?.aborted || !selection)
      return makeResult("cancelled", question, mode, [], signal?.aborted ? "aborted" : "dismissed");

    const answers = selection.custom
      ? [selection.custom]
      : selection.indices.map(index => options[index]);
    if (!answers.length) return makeResult("cancelled", question, mode, [], "empty_or_dismissed");
    return makeResult("answered", question, mode, answers, undefined,
      mode === "single" && selection.custom ? "custom" : undefined);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    dismiss = undefined;
  }
}

async function askViaUI(
  ctx: ExtensionToolContext,
  question: string,
  options: string[],
  mode: AskMode,
  signal: AbortSignal | undefined
): Promise<AskResult> {
  const opts = dialogOptions(signal);
  if (mode === "text") {
    const answer = await ctx.ui.input(question, "请输入回答", opts);
    if (signal?.aborted || answer === undefined || !answer.trim())
      return makeResult("cancelled", question, mode, [], signal?.aborted ? "aborted" : "empty_or_dismissed");
    return makeResult("answered", question, mode, [answer.trim()]);
  }

  const names = options.map((s, i) => String(i + 1) + ". " + s);
  if (ctx.mode === "tui" && typeof ctx.ui.custom === "function") {
    return askChoiceTui(ctx, question, options, mode, signal);
  }

  if (mode === "single") {
    const selected = await ctx.ui.select(question, [...names, OTHER], opts);
    if (signal?.aborted || selected === undefined)
      return makeResult("cancelled", question, mode, [], signal?.aborted ? "aborted" : "dismissed");
    let answer: string | undefined;
    if (selected === OTHER) {
      answer = await ctx.ui.input(question + "（其他回答）", "", opts);
    } else {
      const index = names.indexOf(selected);
      if (index < 0) return makeResult("unavailable", question, mode, [], "unexpected_selection");
      answer = options[index];
    }
    if (signal?.aborted || answer === undefined || !answer.trim())
      return makeResult("cancelled", question, mode, [], signal?.aborted ? "aborted" : "empty_or_dismissed");
    return makeResult("answered", question, mode, [answer.trim()], undefined,
      selected === OTHER ? "custom" : "option");
  }

  // Fallback for RPC/ACP and minimal hosts without a custom TUI.
  // Native select dialogs reopen to toggle multiple options.
  const chosen = new Set<number>();
  while (true) {
    if (signal?.aborted) return makeResult("cancelled", question, mode, [], "aborted");
    const entries = options.map((s, i) => (chosen.has(i) ? "[x] " : "[ ] ") + names[i]);
    const customLabel = OTHER;
    const selection = await ctx.ui.select(
      question + "（逐项勾选，最后提交）",
      [...entries, customLabel, SUBMIT, CANCEL],
      opts
    );
    if (signal?.aborted || selection === undefined || selection === CANCEL)
      return makeResult("cancelled", question, mode, [], signal?.aborted ? "aborted" : "dismissed");
    if (selection === SUBMIT) {
      const answers = options.filter((_s, i) => chosen.has(i));
      if (answers.length > 0) return makeResult("answered", question, mode, answers);
      ctx.ui.notify("至少选择一项后再提交。", "warning");
      continue;
    }
    if (selection === customLabel) {
      const input = await ctx.ui.input(question + "（自定义将替代已有选项）", "", opts);
      if (signal?.aborted) return makeResult("cancelled", question, mode, [], "aborted");
      if (input === undefined) continue; // Return to earlier checkmarks on native Escape.
      if (input.trim()) return makeResult("answered", question, mode, [input.trim()]);
      ctx.ui.notify("自定义不能为空。", "warning");
      continue;
    }
    const index = entries.indexOf(selection);
    if (index === -1) return makeResult("unavailable", question, mode, [], "unexpected_selection");
    if (chosen.has(index)) chosen.delete(index);
    else chosen.add(index);
  }
}

/**
 * Pi's executionMode=sequential serializes tool calls inside the same agent.
 * This extra lock protects direct API calls and extension reuse in test hosts.
 * An aborted queued call releases its slot without opening a new dialog.
 */
function createUILock() {
  let tail: Promise<void> = Promise.resolve();

  return async function run<T>(action: () => Promise<T>, signal: AbortSignal | undefined, onAbort: () => T): Promise<T> {
    let release!: () => void;
    const ticket = new Promise<void>(resolve => { release = resolve; });
    const previous = tail;
    tail = previous.then(() => ticket, () => ticket);
    try {
      if (signal?.aborted) return onAbort();
      if (!signal) {
        await previous;
      } else {
        await new Promise<void>(resolve => {
          const onDone = () => {
            signal.removeEventListener("abort", onDone);
            resolve();
          };
          signal.addEventListener("abort", onDone, { once: true });
          void previous.then(onDone, onDone);
        });
      }
      if (signal?.aborted) return onAbort();
      return await action();
    } finally {
      release();
    }
  };
}

/**
 * Transcript rendering is intentionally separate from the model-facing result.
 * Without explicit renderers, another UI plugin may present the tool payload as
 * generic JSON or attempt to interpret it as a different question-tool schema.
 */
function safeDisplay(input: unknown): string {
  return String(input ?? "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function renderAnswer(details: AskDetails | undefined): string | undefined {
  if (!details) return undefined;
  switch (details.status) {
    case "answered": {
      // Accept both the new structured format and legacy string[] session history.
      const values = (details.answers as Array<AskAnswer | string>).flatMap(answer => {
        if (typeof answer === "string") return [answer];
        if (answer.kind === "multi") return answer.selected ?? [];
        return answer.answer ? [answer.answer] : [];
      });
      return values.length ? "Selected: " + values.map(safeDisplay).join(", ") : "No answer recorded";
    }
    case "cancelled":
      return "Cancelled — no answer selected";
    case "unavailable":
      return "Unavailable — no interactive answer";
    case "invalid":
      return "Invalid question arguments";
  }
}

export default function registerAskUser(pi: ExtensionAPI) {
  const locked = createUILock();

  pi.registerTool({
    name: "ask_user_question",
    label: "Ask User",
    exposure: "model-only",
    executionMode: "sequential",
    description: "Ask the user when a decision or missing information is necessary to proceed. Do not guess. Provide options for choices; use multiSelect for multiple answers. Do not include an Other/custom-input option; the UI adds one automatically.",
    parameters: askParams,
    async execute(_id, params, signal, _update, ctx) {
      const parsed = cleanParams(params);
      if (!parsed.ok)
        return makeResult("invalid", parsed.question, parsed.mode, [], parsed.reason);
      const { question, mode, options } = parsed;
      const cancel = () => makeResult("cancelled", question, mode, [], "aborted");
      if (signal?.aborted) return cancel();
      if (!ctx.hasUI || ctx.mode === "print" || ctx.mode === "json")
        return makeResult("unavailable", question, mode, [], "no_interactive_ui");

      return locked(async () => {
        try {
          return await askViaUI(ctx, question, options, mode, signal);
        } catch {
          return signal?.aborted
            ? cancel()
            : makeResult("unavailable", question, mode, [], "ui_failure");
        }
      }, signal, cancel);
    },
    renderCall(args, theme, context) {
      const question = safeDisplay(args.question) || "(no question)";
      const lines = [theme.fg("accent", "? " + question)];
      if (context.expanded && args.options?.length) {
        lines.push(theme.fg("muted", args.options.map((item, i) => `${i + 1}. ${safeDisplay(item)}`).join("  /  ")));
      }
      return new Text(lines.join("\n"), 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details as AskDetails | undefined;
      const fallback = result.content.filter(item => item.type === "text").map(item => item.text).join(" ").trim()
        || "No result recorded";
      const text = renderAnswer(details) ?? fallback;
      const color = details?.status === "answered" ? "success"
        : details?.status === "cancelled" ? "muted" : "warning";
      return new Text(theme.fg(color, text), 0, 0);
    }
  });
}
