---
applies: ["src/vscode/**"]
---
# Extension layer

- Every user-facing string lives in `src/core/messages.ts` (shared with the CLI), in both `es` and `en`.
- Manifest strings go in `package.nls.json` and `package.nls.es.json`.
- Never overwrite a hand-edited generated file without asking.
