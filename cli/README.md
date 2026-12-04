# concord-agents

Command-line version of [Concord](https://marketplace.visualstudio.com/items?itemName=davidaguilar.concord-agents): keeps your AI agent instructions (`CLAUDE.md`, `AGENTS.md`, Copilot and Cursor rules) in sync and checks them against the real project. It's built for CI.

```bash
npx concord-agents check              # fails if an instruction is wrong or a generated file is stale
npx concord-agents generate           # writes AGENTS.md, CLAUDE.md, .claude/rules, Copilot and Cursor files
npx concord-agents preview src/a.ts   # which rules each agent receives for that file
```

`check` validates:

- commands (`npm run x`, `pnpm x`, `make x`…) against `package.json` scripts and Makefiles;
- the package manager against your lockfile;
- file paths, libraries and versions mentioned in the text, `@imports` and globs;
- that the generated files are up to date.

It reads `concord.targets`, `concord.sourceDir` and `concord.exclude` from `.vscode/settings.json`, so the editor and CI share one config.

## GitHub Actions

```yaml
name: Agent instructions
on: [pull_request]
jobs:
  concord:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npx concord-agents check
```

On GitHub Actions, problems appear as annotations on the pull request.

## Options

| Option | |
|---|---|
| `--targets claude,agents,copilot,cursor` | Which files to generate. |
| `--source-dir <dir>` | Source rules folder (default `.agents/rules`). |
| `--exclude <glob>` | Ignore matching instruction files (repeatable). |
| `--format text\|json\|github` | Output format. |
| `--max-warnings <n>` | Warnings allowed before failing (default 0). |
| `--force` | `generate`: overwrite generated files edited by hand. |
| `--lang es\|en` | Message language. |

MIT
