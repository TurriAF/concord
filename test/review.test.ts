import { describe, expect, it } from 'vitest'
import { buildReviewPrompt, locate, locateFindings, parseLooseJson, type Review } from '../src/core/review.js'
import { makeProject } from './helpers.js'

describe('AI review helpers', () => {
  it('builds a prompt with project facts and files as data', () => {
    const { project } = makeProject({ 'package.json': { scripts: { dev: 'vite' }, dependencies: { react: '^19.0.0' } }, 'src/app.tsx': '', 'pnpm-lock.yaml': '' })
    const prompt = buildReviewPrompt(project, [{ path: 'CLAUDE.md', text: 'Use Redux.' }], 'español')
    expect(prompt).toContain('language: español')
    expect(prompt).toContain('scripts: dev')
    expect(prompt).toContain('react@^19.0.0')
    expect(prompt).toContain('Lockfiles: .: pnpm')
    expect(prompt).toContain('<instruction_file path="CLAUDE.md">\nUse Redux.\n</instruction_file>')
  })

  it('parses JSON from free text and validates it', () => {
    const json = '{"findings":[{"kind":"unclear","severity":"info","file":"a.md","quote":"x","message":"m","suggestion":null,"relatedFile":null,"relatedQuote":null}]}'
    expect(parseLooseJson('Here you go:\n```json\n' + json + '\n```').findings).toHaveLength(1)
    expect(() => parseLooseJson('{"findings":[{"kind":"bogus"}]}')).toThrow()
    expect(() => parseLooseJson('sorry')).toThrow()
  })

  it('locates quotes tolerating whitespace', () => {
    expect(locate('a\nUse   the\n  store.', 'Use the store.')).toEqual({ line: 1, start: 0, endLine: 2, end: 8 })
    expect(locate('hello', 'nope')).toBeUndefined()
  })

  it('turns findings into diagnostics with fixes', () => {
    const text = '# Rules\n\nState lives in Redux.\n\n## Testing\nRun tests.'
    const review: Review = {
      findings: [
        { kind: 'outdated', severity: 'warning', file: 'CLAUDE.md', quote: 'State lives in Redux.', message: 'Redux is gone', suggestion: 'State lives in Zustand stores.', relatedFile: null, relatedQuote: null },
        { kind: 'missing', severity: 'info', file: 'CLAUDE.md', quote: 'Run tests.', message: 'No migration docs', suggestion: 'Run `npm run db:migrate` after schema changes.', relatedFile: null, relatedQuote: null },
        { kind: 'unclear', severity: 'info', file: 'other.md', quote: 'x', message: 'ignored', suggestion: null, relatedFile: null, relatedQuote: null },
      ],
    }
    const d = locateFindings(review, [{ path: 'CLAUDE.md', text }])
    expect(d).toHaveLength(2)
    expect(d[0]).toMatchObject({ line: 2, start: 0, end: 21, severity: 'warning', fixes: [{ title: 'ai-apply', edits: [{ text: 'State lives in Zustand stores.' }] }] })
    expect(d[1]).toMatchObject({ line: 5, fixes: [{ title: 'ai-add', edits: [{ line: 5, start: 10, end: 10 }] }] })
  })
})
