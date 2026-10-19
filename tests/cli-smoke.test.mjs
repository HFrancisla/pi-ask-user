import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");

test("actual Pi CLI starts in isolated offline RPC mode without extension load warnings", { timeout: 20000 }, async () => {
  const temporaryAgentDir = await mkdtemp(join(tmpdir(), "pi-ask-user-smoke-"));
  try {
    const args = [
      cli, "--mode", "rpc", "--offline", "--no-session", "--no-extensions",
      "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes",
      "--no-context-files", "-e", root
    ];
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: { ...process.env, PI_CODING_AGENT_DIR: temporaryAgentDir, PI_OFFLINE: "1" },
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", str => { stdout += str; });
    child.stderr.setEncoding("utf8").on("data", str => { stderr += str; });
    const completed = new Promise((resolveDone, rejectDone) => {
      child.on("error", rejectDone);
      child.on("close", code => resolveDone(code));
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    try {
      child.stdin.end(JSON.stringify({ id: "smoke", type: "get_state" }) + "\n");
      const code = await completed;
      assert.equal(code, 0, "Pi RPC exited nonzero: " + stderr);
    } finally {
      clearTimeout(timer);
    }
    const messages = stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
    const response = messages.find(item => item.id === "smoke");
    assert.equal(response?.command, "get_state");
    assert.equal(response?.success, true, "Pi CLI did not respond correctly: " + stdout);
    assert.doesNotMatch(stderr, /Host-provided extension packages|Failed to load extension|Cannot find module/i);
  } finally {
    await rm(temporaryAgentDir, { recursive: true, force: true });
  }
});
