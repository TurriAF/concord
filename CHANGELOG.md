# Changelog

## 0.1.0

- Source rules in `.agents/rules/` with `applies` and `targets` frontmatter.
- Generates `AGENTS.md` (root and nested), `.claude/rules/concord/*.md` and a `CLAUDE.md` that imports `AGENTS.md`.
- Validation of commands, package manager, paths, libraries, versions, `@imports`, globs, duplicates and sync state, with quick fixes.
- Import of existing `CLAUDE.md`, `AGENTS.md` and `.claude/rules` files.
- AI review with GitHub Copilot or your own Anthropic API key.
- English and Spanish interface.
