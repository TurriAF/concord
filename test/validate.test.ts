import { describe, expect, it } from 'vitest'
import { extractCommands } from '../src/core/commands.js'
import { parseMarkdown } from '../src/core/markdown.js'
import { checkContent, closest, validate } from '../src/core/validate.js'
import { DEFAULT_SETTINGS } from '../src/core/types.js'
import { makeProject } from './helpers.js'

const pkg = (extra: object = {}) => ({
  name: 'app',
  scripts: { dev: 'vite', build: 'vite build', test: 'vitest run', 'test:e2e': 'playwright test', lint: 'eslint .' },
  devDependencies: { vite: '^6.0.0', vitest: '^3.0.0', '@playwright/test': '^1.50.0', eslint: '^9.0.0' },
  dependencies: { react: '^19.1.0', zustand: '^5.0.0', 'drizzle-orm': '^0.40.0' },
  ...extra,
})

const check = (project: ReturnType<typeof makeProject>['project'], text: string, file = 'CLAUDE.md') =>
  checkContent(project, file, text, { importsWork: true, importsLeak: false }).diagnostics

describe('markdown parsing', () => {
  it('finds inline code and fenced shell lines, skipping comments and non-shell fences', () => {
    const md = parseMarkdown(['Run `npm test`.', '<!-- `npm run hidden` -->', '```bash', '$ npm run dev', '```', '```ts', 'npm run nope', '```'].join('\n'))
    expect(md.codeSpans.map((s) => s.text)).toEqual(['npm test', '$ npm run dev', 'npm run nope'])
    expect(md.codeSpans[1].block).toBe(1)
    expect(md.codeSpans[2].lang).toBe('ts')
  })

  it('honours concord-ignore comments', () => {
    const md = parseMarkdown('<!-- concord-ignore-next-line -->\n`npm run ghost`\n`npm run x` <!-- concord-ignore -->')
    expect([...md.ignored]).toEqual([1, 2])
  })
})

describe('command extraction', () => {
  const cmds = (text: string, dir = '') => extractCommands(parseMarkdown(text).codeSpans, dir)

  it('understands npm, pnpm, yarn and bun script syntax', () => {
    const refs = cmds('`npm run build` `npm test` `pnpm lint` `yarn dev` `bun run e2e` `pnpm install` `yarn add zod` `bun test`')
    const scripts = refs.filter((r) => r.kind === 'script').map((r) => (r.kind === 'script' ? `${r.manager}:${r.script}` : ''))
    expect(scripts).toEqual(['npm:build', 'npm:test', 'pnpm:lint', 'yarn:dev', 'bun:e2e'])
  })

  it('follows cd inside a fenced block and workspace flags', () => {
    const refs = cmds('```sh\ncd apps/api\nnpm run dev\n```\n`npm run build -w apps/web` `yarn workspace web build` `pnpm --filter api test`')
    const s = refs.filter((r) => r.kind === 'script') as Extract<(typeof refs)[number], { kind: 'script' }>[]
    expect(s[0]).toMatchObject({ script: 'dev', ctxDir: 'apps/api' })
    expect(s[1]).toMatchObject({ script: 'build', workspace: 'apps/web' })
    expect(s[2]).toMatchObject({ script: 'build', workspace: 'web' })
    expect(s[3]).toMatchObject({ script: 'test', workspace: 'api' })
  })

  it('ignores placeholders and env assignments', () => {
    const refs = cmds('`npm run <script>` `NODE_ENV=test npm run build` `make $(TARGET)`')
    expect(refs.filter((r) => r.kind === 'script').map((r) => (r.kind === 'script' ? r.script : ''))).toEqual(['build'])
    expect(refs.some((r) => r.kind === 'make')).toBe(false)
  })
})

describe('content checks', () => {
  it('flags npm scripts that do not exist and suggests the closest one', () => {
    const { project } = makeProject({ 'package.json': pkg() })
    const d = check(project, 'Run `npm run test:e2ee` and `npm run build` then `npm run deploy`.')
    expect(d.map((x) => [x.code, x.params.script])).toEqual([
      ['missing-script', 'test:e2ee'],
      ['missing-script', 'deploy'],
    ])
    expect(d[0].fixes?.[0]).toMatchObject({ kind: 'edit', edits: [{ text: 'test:e2e' }] })
    expect(d[1].fixes).toBeUndefined()
  })

  it('resolves scripts in workspaces and after cd', () => {
    const { project } = makeProject({
      'package.json': { name: 'root', workspaces: ['apps/*'], scripts: { dev: 'x' } },
      'apps/api/package.json': { name: 'api', scripts: { start: 'node .', migrate: 'drizzle-kit push' } },
    })
    expect(check(project, '`npm run migrate -w apps/api` `npm run migrate --workspace=api`')).toEqual([])
    expect(check(project, '```bash\ncd apps/api && npm run migrate\n```')).toEqual([])
    expect(check(project, '`npm run migrate`').map((x) => x.code)).toEqual(['missing-script'])
    expect(check(project, '`npm run seed -w api`')[0].params.where).toBe('api')
  })

  it('flags make targets', () => {
    const { project } = makeProject({ Makefile: 'build:\n\tgo build\ntest: build\n\tgo test\n.PHONY: build test\n' })
    const d = check(project, '`make test` `make tset`')
    expect(d.map((x) => x.params.target)).toEqual(['tset'])
    expect(d[0].fixes?.[0]).toMatchObject({ edits: [{ text: 'test' }] })
  })

  it('flags the wrong package manager based on the lockfile', () => {
    const { project } = makeProject({ 'package.json': pkg(), 'package-lock.json': '{}' })
    const d = check(project, 'Install with `pnpm install` and run `pnpm dev`.')
    expect(d.map((x) => [x.code, x.params.used, x.params.expected])).toEqual([
      ['wrong-package-manager', 'pnpm', 'npm'],
      ['wrong-package-manager', 'pnpm', 'npm'],
    ])
    expect(d[0].fixes?.[0]).toMatchObject({ edits: [{ text: 'npm' }] })
    expect(d[1].fixes?.[0]).toMatchObject({ edits: [{ text: 'npm run' }] })
  })

  it('flags paths that do not exist, but not packages, globs, URLs or existing files', () => {
    const { project } = makeProject({ 'package.json': pkg(), 'src/config.ts': '', 'src/db/schema.ts': '' })
    const d = check(
      project,
      [
        'Config lives in `src/config.ts` and `src/settings.ts`.',
        'Schema: `src/schema.ts`. Imports from `drizzle-orm/pg-core`, `@types/node`.',
        'Tests in `src/**/*.test.ts`. Docs at `https://example.com/a.md`. Copy `.env`. Version `1.2.3`.',
      ].join('\n'),
    )
    expect(d.map((x) => [x.code, x.params.path])).toEqual([
      ['missing-path', 'src/settings.ts'],
      ['missing-path', 'src/schema.ts'],
    ])
    expect(d[1].fixes?.[0]).toMatchObject({ edits: [{ text: 'src/db/schema.ts' }] })
  })

  it('checks @imports in Claude files', () => {
    const { project } = makeProject({ 'docs/api.md': '', 'package.json': pkg() })
    const d = check(project, 'See @docs/api.md and @docs/missing.md. Ping @david. Use `@types/node`.')
    expect(d.map((x) => [x.code, x.params.target])).toEqual([['broken-import', 'docs/missing.md']])
  })

  it('detects libraries that were replaced, ignoring negations and comparisons', () => {
    const { project } = makeProject({ 'package.json': pkg() })
    const d = check(
      project,
      [
        'Write tests with Jest.',
        'Global state goes in Redux.',
        'Never use Jest here.',
        'Vitest has a Jest-compatible API.',
        'We migrated from Redux to Zustand.',
        'Use Prisma for the database.',
      ].join('\n'),
    )
    expect(d.map((x) => [x.code, x.params.mentioned, x.params.installed])).toEqual([
      ['wrong-library', 'Jest', 'Vitest'],
      ['wrong-library', 'Redux', 'Zustand'],
      ['wrong-library', 'Prisma', 'Drizzle'],
    ])
    expect(d[0].fixes?.[0]).toMatchObject({ edits: [{ text: 'Vitest' }] })
  })

  it('detects outdated major versions', () => {
    const { project } = makeProject({ 'package.json': pkg() })
    const d = check(project, 'This is a React 18 app. We will not upgrade from React 17.')
    expect(d.map((x) => [x.code, x.params.mentioned, x.params.actual])).toEqual([['version-mismatch', 18, 19]])
    expect(d[0].fixes?.[0]).toMatchObject({ edits: [{ text: '19' }] })
  })

  it('skips files marked concord-ignore-file', () => {
    const { project } = makeProject({ 'package.json': pkg() })
    expect(check(project, '<!-- concord-ignore-file -->\n`npm run nope`')).toEqual([])
  })
})

describe('closest', () => {
  it('suggests near matches only', () => {
    expect(closest('tset', ['test', 'build'])).toBe('test')
    expect(closest('e2e', ['test:e2e', 'dev'])).toBe('test:e2e')
    expect(closest('deploy', ['test', 'build'])).toBeUndefined()
  })
})

describe('validate (whole project)', () => {
  it('validates rules, hand-written files and duplicates', () => {
    const { project } = makeProject({
      'package.json': pkg(),
      '.agents/rules/10-testing.md': '---\napplies: ["src/legacy/**"]\nfoo: 1\n---\n# Testing\n\nRun `npm run tst` before committing changes to the codebase.\n',
      '.cursorrules': 'Run `npm run tst` before committing changes to the codebase.\n',
      'src/app.ts': '',
    })
    const { diagnostics, rules } = validate(project, DEFAULT_SETTINGS)
    expect(rules).toHaveLength(1)
    const codes = diagnostics.map((d) => `${d.file}:${d.code}`)
    expect(codes).toContain('.agents/rules/10-testing.md:frontmatter-unknown-key')
    expect(codes).toContain('.agents/rules/10-testing.md:glob-no-match')
    expect(codes).toContain('.agents/rules/10-testing.md:missing-script')
    expect(codes).toContain('.cursorrules:missing-script')
    expect(codes).toContain('.cursorrules:duplicate')
  })

  it('skips excluded files', () => {
    const { project } = makeProject({ 'package.json': pkg(), 'examples/demo/CLAUDE.md': '`npm run nope`' })
    expect(validate(project, DEFAULT_SETTINGS).diagnostics.map((d) => d.code)).toContain('missing-script')
    const r = validate(project, { ...DEFAULT_SETTINGS, exclude: ['examples/**'] })
    expect(r.diagnostics).toEqual([])
    expect(r.files).toEqual([])
  })

  it('asks to import AGENTS.md from a hand-written CLAUDE.md', () => {
    const { project } = makeProject({ '.agents/rules/a.md': 'Be nice.', 'CLAUDE.md': '# My notes\n' })
    const d = validate(project, DEFAULT_SETTINGS).diagnostics.find((x) => x.code === 'missing-agents-import')
    expect(d).toMatchObject({ file: 'CLAUDE.md', fixes: [{ kind: 'edit', edits: [{ text: '@AGENTS.md\n\n' }] }] })
  })
})
