import picomatch from 'picomatch'
import { outputApplies, type GenerateResult, type OutputFile } from './generate.js'
import type { Rule } from './rules.js'
import type { Target } from './types.js'

export interface PreviewEntry {
  rule: Rule
  /** Generated file that delivers it. */
  via: string
  /** Delivered only because the file matches the rule's globs. */
  scoped: boolean
}

export interface PreviewTool {
  tool: Target
  entries: PreviewEntry[]
}

/** Which tools read AGENTS.md natively (root and nested) in addition to their own files. */
const READS_AGENTS: Target[] = ['agents', 'copilot', 'cursor']

/**
 * What each agent receives when it works on `file`, computed from the generated output
 * (not from disk), so it reflects unsaved source rules after a regenerate.
 */
export function previewFor(result: GenerateResult, rules: Rule[], targets: Target[], file: string): PreviewTool[] {
  const byFile = new Map(rules.map((r) => [r.file, r]))
  const agentsOutputs = targets.includes('agents') ? result.files.filter((f) => f.tool === 'agents') : []
  const rootAgents = agentsOutputs.find((f) => f.path === 'AGENTS.md')

  const outputsFor = (tool: Target): OutputFile[] => {
    const own = result.files.filter((f) => f.tool === tool)
    if (tool === 'claude') {
      // The generated/hand-written CLAUDE.md imports the root AGENTS.md; nested AGENTS.md are not read by Claude.
      return rootAgents ? [...own, rootAgents] : own
    }
    return READS_AGENTS.includes(tool) ? [...new Set([...own, ...agentsOutputs])] : own
  }

  return targets.map((tool) => {
    const seen = new Set<string>()
    const entries: PreviewEntry[] = []
    for (const output of outputsFor(tool)) {
      if (!outputApplies(output, file)) continue
      for (const source of output.sources) {
        const rule = byFile.get(source)
        if (!rule || seen.has(source)) continue
        if (rule.applies.length && !picomatch(rule.applies, { dot: true })(file)) continue
        seen.add(source)
        entries.push({ rule, via: output.path, scoped: rule.applies.length > 0 })
      }
    }
    entries.sort((a, b) => rules.indexOf(a.rule) - rules.indexOf(b.rule))
    return { tool, entries }
  })
}
