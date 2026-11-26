# pi-ask-user

[English](README.md) | [简体中文](README.zh-CN.md)

A lightweight [Pi](https://github.com/earendil-works/pi) extension that adds a single `ask_user_question` tool for free-text, single-choice, and multiple-choice questions. Designed to keep the model-facing tool schema small.

## Install

```bash
pi install npm:@hfrancisla/pi-ask-user
```

Restart Pi or run `/reload`. Remove any other extension registering `ask_user_question` to avoid tool-name conflicts. Requires Node.js >=22.19; development and tests track Pi 1.6.1.

## Usage

The model calls `ask_user_question` with `question` and optional `options` / `multiSelect`:

`{"question":"Which database?","options":["PostgreSQL","SQLite"]}`

- Omit `options` for free-text input; set `multiSelect: true` to allow multiple answers.
- In the terminal, use **↑/↓** to navigate, **Space** to toggle multiple choices, **Enter** to submit, and **Esc** to cancel.
- Every choice menu includes **Custom**: type directly on that row. Custom input overrides preset selections; leaving the row restores previous selections without losing the draft.
- RPC/ACP clients fall back to Pi's native input/select dialogs. Cancellation, unavailable UI, and invalid arguments are reported explicitly.
- Only one question is asked per call. `details.answers` is the current answer string array; cancelled, unavailable, and invalid results return an empty array.

The extension does not call a model, modify the system prompt, or access the network. See [design details](docs/DESIGN.zh-CN.md) for TUI behavior and the answer contract.

## Development

```bash
npm ci
npm run verify       # Typecheck and tests
npm pack --dry-run   # Inspect publish contents
```

## Release

Version: **0.1.0**. The package is published as public under `@hfrancisla`:

```bash
npm publish --access public
```

MIT License. See [LICENSE](LICENSE).
