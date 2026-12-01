## 0.3.7

Fixes for the automated plugin review — no change in behaviour.

- Page pictures for the assistant: text blocks are measured with a constructable stylesheet inside a shadow root and parsed with `DOMParser` (no `<style>` element, no inline styles on the host, no `innerHTML`).
- Lint directives carry a reason.
- `minAppVersion` is now 1.8.7 (the per-device view position uses `loadLocalStorage` / `saveLocalStorage`).
