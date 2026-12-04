---
applies: ["src/vscode/**"]
---
# Extension layer

- Every user-facing string lives in `src/vscode/messages.ts`, in both `es` and `en`.
- Manifest strings go in `package.nls.json` and `package.nls.es.json`.
- Never overwrite a hand-edited generated file without asking.
