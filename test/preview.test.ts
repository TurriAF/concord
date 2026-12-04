import { describe, expect, it } from 'vitest'
import { generate } from '../src/core/generate.js'
import { previewFor } from '../src/core/preview.js'
import { loadRules } from '../src/core/rules.js'
import type { Target } from '../src/core/types.js'
import { makeProject } from './helpers.js'

const SRC = '.agents/rules'
const tree = {
  [`${SRC}/10-general.md`]: '# General\nBe concise.\n',
  [`${SRC}/20-api.md`]: '---\napplies: ["src/api/**"]\n---\n# API\nValidate input.\n',
  [`${SRC}/30-tests.md`]: '---\napplies: ["**/*.test.ts"]\n---\n# Tests\nUse describe.\n',
  [`${SRC}/40-claude.md`]: '---\ntargets: [claude]\n---\n# Claude only\nPlan first.\n',
}

function preview(targets: Target[], file: string) {
  const { project } = makeProject(tree)
  const rules = loadRules(project, SRC)
  const result = generate(project, rules, targets, SRC)
  return Object.fromEntries(previewFor(result, rules, targets, file).map((t) => [t.tool, t.entries.map((e) => `${e.rule.title}@${e.via}`)]))
}

describe('preview', () => {
  it('shows what each agent gets for an API test file', () => {
    expect(preview(['claude', 'agents', 'cursor'], 'src/api/users.test.ts')).toEqual({
      claude: ['General@AGENTS.md', 'API@.claude/rules/concord/20-api.md', 'Tests@AGENTS.md', 'Claude only@.claude/rules/concord/40-claude.md'],
      agents: ['General@AGENTS.md', 'API@src/api/AGENTS.md', 'Tests@AGENTS.md'],
      cursor: ['General@AGENTS.md', 'API@src/api/AGENTS.md', 'Tests@AGENTS.md'],
    })
  })

  it('leaves out scoped rules that do not match', () => {
    expect(preview(['agents'], 'README.md')).toEqual({ agents: ['General@AGENTS.md'] })
    expect(preview(['copilot'], 'src/ui/Button.tsx')).toEqual({ copilot: ['General@.github/copilot-instructions.md'] })
  })
})
