---
applies: ["src/core/**"]
---
# Core

- Never import `vscode` here: the core must stay testable with plain Vitest.
- Functions are pure where possible; disk access goes through the `Project` object from `src/core/project.ts`.
- Every new check needs a unit test in `test/validate.test.ts` with a positive and a negative case.
- Prefer false negatives over false positives: a noisy linter gets uninstalled.
