import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { run, stripJsonComments } from '../src/cli/main.js'
import { makeProject } from './helpers.js'

function cli(root: string, ...args: string[]) {
  const out: string[] = []
  const code = run(args, root, (s) => out.push(s))
  return { code, out: out.join('\n') }
}

const tree = {
  'package.json': { scripts: { test: 'vitest' }, devDependencies: { vitest: '^3.0.0' } },
  '.agents/rules/10-general.md': '# General\nRun `npm test`.\n',
}

describe('cli', () => {
  it('check passes on a clean project and fails on problems', () => {
    const { root } = makeProject({ ...tree, 'AGENTS.md': 'x' })
    expect(cli(root, 'check', '--format', 'text').code).toBe(0)
    const bad = makeProject({ ...tree, '.agents/rules/20-x.md': 'Run `npm run nope`.' })
    const r = cli(bad.root, 'check', '--format', 'text', '--lang', 'en')
    expect(r.code).toBe(1)
    expect(r.out).toContain('.agents/rules/20-x.md:1:14')
    expect(r.out).toContain('Script "nope" doesn\'t exist')
  })

  it('emits GitHub annotations and respects --max-warnings', () => {
    const { root } = makeProject({ ...tree, '.agents/rules/20-x.md': 'Run `npm run nope`.' })
    const r = cli(root, 'check', '--format', 'github', '--max-warnings', '5')
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/^::warning file=\.agents\/rules\/20-x\.md,line=1,col=14,title=Concord \(missing-script\)::/m)
  })

  it('generate writes files, then check sees them in sync', () => {
    const { root } = makeProject(tree)
    expect(cli(root, 'generate').code).toBe(0)
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toContain('Run `npm test`.')
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(true)
    expect(cli(root, 'check').code).toBe(0)
    expect(cli(root, 'generate').out).toContain('up to date')
  })

  it('reads targets and exclude from .vscode/settings.json (with comments)', () => {
    const { root } = makeProject({
      ...tree,
      '.vscode/settings.json': '{\n  // shared with the editor\n  "concord.targets": ["cursor"],\n  "concord.exclude": ["fixtures/**"],\n}',
      'fixtures/CLAUDE.md': '`npm run nope`',
    })
    expect(cli(root, 'generate').out).toContain('.cursor/rules/concord-10-general.mdc')
    expect(cli(root, 'check').code).toBe(0)
  })

  it('preview lists rules per tool', () => {
    const { root } = makeProject(tree)
    const r = cli(root, 'preview', 'src/a.ts', '--targets', 'agents')
    expect(r.out).toContain('agents')
    expect(r.out).toContain('General')
  })

  it('strips JSONC comments without touching strings', () => {
    expect(JSON.parse(stripJsonComments('{"a": "http://x", /* c */ "b": [1,], // x\n}'))).toEqual({ a: 'http://x', b: [1] })
  })
})
