import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { loadExtensions } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("Pi 1.3 real loader discovers package manifest and registers exactly one tool", async () => {
  const loaded = await loadExtensions([root], root);
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  const extension = loaded.extensions[0];
  assert.equal(extension.tools.size, 1);
  const registered = extension.tools.get("ask_user_question");
  assert.ok(registered);
  assert.equal(registered.definition.exposure, "model-only");
  assert.equal(registered.definition.executionMode, "sequential");
  assert.deepEqual([...Object.keys(registered.definition.parameters.properties)], [
    "question", "options", "multiSelect"
  ]);
  assert.equal(extension.handlers.size, 0, "no hidden prompt/context hooks");
});

test("loaded Pi extension can execute with SDK's actual registered definition", async () => {
  const loaded = await loadExtensions([root], root);
  assert.deepEqual(loaded.errors, []);
  const actual = loaded.extensions[0].tools.get("ask_user_question").definition;
  const ctx = {
    hasUI: true,
    mode: "rpc",
    ui: {
      select: async (_question, options) => options[1],
      input: async () => "custom",
      notify() {}
    }
  };
  const response = await actual.execute("sdk-test", {
    question: "Which?",
    options: ["A", "B"]
  }, undefined, undefined, ctx);
  assert.equal(response.details.status, "answered");
  assert.equal(response.details.cancelled, false);
  assert.deepEqual(response.details.answers, [
    { questionIndex: 0, question: "Which?", kind: "option", answer: "B" }
  ]);
});
