# Changelog

## Unreleased

- Upgrade the development baseline to Pi 1.6.1 and TypeScript 7.
- Simplify `details.answers` to the extension's current string-array contract and remove third-party/legacy compatibility layers.
- Use Pi's injected selection and input keybindings in the custom TUI.

## 0.1.0 (2026-10-19)

- Add `ask_user_question` for free-text, single-choice, and multiple-choice prompts.
- Add inline custom answers, terminal/RPC fallbacks, and structured answer details.
- Add automated tests for Pi 1.3 integration and UI edge cases.
