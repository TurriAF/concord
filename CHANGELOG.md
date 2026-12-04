# Changelog

## 0.2.0

- Generates GitHub Copilot (`copilot-instructions.md`, `*.instructions.md` with `applyTo`) and Cursor / Grok Build (`.mdc` with `globs` / `alwaysApply`) files, without duplicating what they already read from `AGENTS.md`.
- Imports Copilot instructions, Cursor rules and `.cursorrules`.
- New panel: what each agent sees for the file in the active editor.
- CLI `concord-agents` (`check`, `generate`, `preview`) with GitHub Actions annotations.
- `concord.exclude` setting.
- Fix: a rule scoped with a non-directory glob reached Claude twice (through `AGENTS.md` and `.claude/rules`).
- Fix: regenerating never deletes generated files that belong to a sub-project or an excluded folder.

## 0.1.0

- Source rules in `.agents/rules/` with `applies` and `targets` frontmatter.
- Generates `AGENTS.md` (root and nested), `.claude/rules/concord/*.md` and a `CLAUDE.md` that imports `AGENTS.md`.
- Validation of commands, package manager, paths, libraries, versions, `@imports`, globs, duplicates and sync state, with quick fixes.
- Import of existing `CLAUDE.md`, `AGENTS.md` and `.claude/rules` files.
- AI review with GitHub Copilot or your own Anthropic API key.
- English and Spanish interface.
