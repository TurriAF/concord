# Concord

VS Code extension that keeps AI agent instructions in `.agents/rules/` and generates `AGENTS.md` and Claude Code rules from them.

## Commands

- `npm test`: unit tests (Vitest) for the core.
- `npm run typecheck`: TypeScript, no emit.
- `npm run test:e2e`: launches a real VS Code with the extension on `test/e2e/fixture`.
- `npm run build`: bundles `src/vscode/extension.ts` with esbuild into `dist/`.

Run `npm run typecheck` and `npm test` before finishing any change.

## Structure

- `src/core/`: pure logic (scan, parse, validate, generate, import, AI prompt). No VS Code dependency.
- `src/vscode/`: thin extension layer (diagnostics, quick fixes, tree views, commands, AI providers).
- `src/cli/`: command-line version (`check`, `generate`, `preview`), published to npm as `concord-agents` from `cli/`.
