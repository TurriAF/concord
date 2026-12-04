import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import picomatch from 'picomatch'
import { MARKER, isGenerated } from './detect.js'
import { demoteHeadings, stripConcordComments, splitLines } from './markdown.js'
import { parentDir, type Project } from './project.js'
import { effectiveTargets, type Rule } from './rules.js'
import type { Target } from './types.js'

export interface OutputFile {
  path: string
  content: string
  /** Source rule files this output was built from. */
  sources: string[]
  /** Tool whose format this is. */
  tool: Target
  /** Globs the file is limited to (undefined = always loaded). For nested AGENTS.md: the directory. */
  scope?: string[]
}

export type ClaudeImport =
  /** Not needed (AGENTS.md is not a target, or Claude isn't). */
  | { state: 'not-needed' }
  /** A hand-written CLAUDE.md already imports AGENTS.md. */
  | { state: 'ok'; file: string }
  /** A hand-written CLAUDE.md exists but doesn't import AGENTS.md. */
  | { state: 'missing'; file: string }
  /** No CLAUDE.md: Concord generates one. */
  | { state: 'generated' }

export interface GenerateResult {
  files: OutputFile[]
  claudeImport: ClaudeImport
}

export const CLAUDE_RULES_DIR = '.claude/rules/concord'
export const COPILOT_FILE = '.github/copilot-instructions.md'
export const COPILOT_DIR = '.github/instructions'
export const CURSOR_DIR = '.cursor/rules'
/** Generated per-rule files for Copilot and Cursor share their folder with hand-written ones: the prefix marks ours. */
export const OWN_PREFIX = 'concord-'
const HASH_RE = /\s*concord:hash=([0-9a-f]+)/

/** Pattern like `src/api/**` or `src/api/**\/*`: maps to a nested AGENTS.md in that directory. */
export function directoryOf(glob: string): string | undefined {
  const m = /^([^*?{}[\]!]+?)\/\*\*(?:\/\*)?$/.exec(glob.replace(/^\.\//, ''))
  return m ? m[1] : undefined
}

/** YAML list with every item double-quoted (globs start with `*`, which YAML treats as an alias). */
export function yamlList(key: string, items: string[]): string {
  return [`${key}:`, ...items.map((i) => `  - ${JSON.stringify(i)}`)].join('\n')
}

function hash(content: string): string {
  return createHash('sha256').update(content.replace(/\r\n/g, '\n')).digest('hex').slice(0, 12)
}

function withoutMarkerLine(content: string): string {
  return splitLines(content)
    .filter((l) => !l.includes(MARKER))
    .join('\n')
}

/** Adds the marker comment (with content hash) at `markerLine`. */
function seal(lines: string[], markerLine: number, sources: string[], sourceDir: string): string {
  const rest = lines.join('\n')
  const from = sources.length === 1 ? sources[0] : sourceDir
  const marker = `<!-- ${MARKER} from ${from}. Edit the source and regenerate; don't edit this file. concord:hash=${hash(rest)} -->`
  const out = [...lines]
  out.splice(markerLine, 0, marker)
  return out.join('\n') + '\n'
}

/** 'ok' when the generated file is untouched, 'edited' when someone changed it by hand. */
export function integrity(content: string): 'ok' | 'edited' | 'unknown' {
  const markerLine = splitLines(content).find((l) => l.includes(MARKER))
  const m = markerLine && HASH_RE.exec(markerLine)
  if (!m) return 'unknown'
  const body = withoutMarkerLine(content).replace(/\n$/, '')
  return hash(body) === m[1] ? 'ok' : 'edited'
}

function cleanBody(body: string, minHeading: number): string {
  return demoteHeadings(stripConcordComments(body), minHeading).trim()
}

function section(rule: Rule, withScope: boolean): string {
  const parts = [`## ${rule.title}`]
  if (withScope && rule.applies.length) parts.push(`_Applies to: ${rule.applies.map((g) => `\`${g}\``).join(', ')}_`)
  const body = cleanBody(rule.body, 3)
  if (body) parts.push(body)
  return parts.join('\n\n')
}

function sectionsFile(path: string, tool: Target, heading: string, sections: string[], sources: string[], sourceDir: string, scope?: string[]): OutputFile {
  const lines = [`# ${heading}`, '', sections.join('\n\n')]
  return { path, tool, scope, sources, content: seal(splitLines(lines.join('\n')), 0, sources, sourceDir) }
}

/** A single-rule file: optional frontmatter, the marker, then `# Title` and the body. */
function ruleFile(path: string, tool: Target, rule: Rule, frontmatter: string[], sourceDir: string, scope?: string[]): OutputFile {
  const lines: string[] = frontmatter.length ? ['---', ...frontmatter, '---'] : []
  const markerAt = lines.length
  lines.push(`# ${rule.title}`)
  const body = cleanBody(rule.body, 2)
  if (body) lines.push('', body)
  return { path, tool, scope, sources: [rule.file], content: seal(splitLines(lines.join('\n')), markerAt, [rule.file], sourceDir) }
}

function claudeRuleFile(rule: Rule, sourceDir: string): OutputFile {
  const fm = rule.applies.length ? splitLines(yamlList('paths', rule.applies)) : []
  return ruleFile(`${CLAUDE_RULES_DIR}/${rule.id}.md`, 'claude', rule, fm, sourceDir, rule.applies.length ? rule.applies : undefined)
}

/** Copilot: `applyTo` is one string with comma-separated globs. */
function copilotRuleFile(rule: Rule, sourceDir: string): OutputFile {
  return ruleFile(`${COPILOT_DIR}/${OWN_PREFIX}${rule.id}.instructions.md`, 'copilot', rule, [`applyTo: ${JSON.stringify(rule.applies.join(','))}`], sourceDir, rule.applies)
}

/** Cursor / Grok Build: `globs` is a comma-separated string; global rules use `alwaysApply: true`. */
function cursorRuleFile(rule: Rule, sourceDir: string): OutputFile {
  const fm = [`description: ${JSON.stringify(rule.title)}`]
  if (rule.applies.length) fm.push(`globs: ${rule.applies.join(', ')}`, 'alwaysApply: false')
  else fm.push('alwaysApply: true')
  return ruleFile(`${CURSOR_DIR}/${OWN_PREFIX}${rule.id}.mdc`, 'cursor', rule, fm, sourceDir, rule.applies.length ? rule.applies : undefined)
}

export function importsAgents(claudeText: string, claudePath: string): boolean {
  const target = claudePath.startsWith('.claude/') ? '(?:\\.\\./)AGENTS\\.md' : '(?:\\./)?AGENTS\\.md'
  return new RegExp(`(^|\\s)@${target}(\\s|$)`, 'm').test(claudeText)
}

/** Builds every file Concord owns from the source rules. Pure: doesn't touch the disk. */
export function generate(project: Project, rules: Rule[], targets: Target[], sourceDir: string): GenerateResult {
  const files: OutputFile[] = []
  const valid = rules.filter((r) => !r.problems.some((p) => p.severity === 'error'))
  const forTarget = (t: Target) => valid.filter((r) => effectiveTargets(r, targets).includes(t))
  const useAgents = targets.includes('agents')
  const useClaude = targets.includes('claude')
  let claudeImport: ClaudeImport = { state: 'not-needed' }

  if (useAgents) {
    const agentRules = forTarget('agents')
    const rootSections: string[] = []
    const rootSources: string[] = []
    const nested = new Map<string, { sections: string[]; sources: string[] }>()
    for (const rule of agentRules) {
      const dirs = rule.applies.map(directoryOf)
      if (rule.applies.length && dirs.every(Boolean)) {
        for (const dir of new Set(dirs as string[])) {
          const entry = nested.get(dir) ?? { sections: [], sources: [] }
          entry.sections.push(section(rule, false))
          entry.sources.push(rule.file)
          nested.set(dir, entry)
        }
      } else {
        rootSections.push(section(rule, true))
        rootSources.push(rule.file)
      }
    }
    if (rootSections.length) files.push(sectionsFile('AGENTS.md', 'agents', 'Project instructions', rootSections, rootSources, sourceDir))
    for (const [dir, entry] of nested) files.push(sectionsFile(`${dir}/AGENTS.md`, 'agents', `Instructions for \`${dir}/\``, entry.sections, entry.sources, sourceDir, [`${dir}/**`]))
  }
  // Rules that reach agents through some AGENTS.md (root or nested). Copilot and Cursor read both natively.
  const inAgentsMd = new Set(files.flatMap((f) => f.sources))

  if (useClaude) {
    const claudeRules = forTarget('claude')
    const agentsRoot = files.find((f) => f.path === 'AGENTS.md')
    for (const rule of claudeRules) {
      // With AGENTS.md as a target, Claude reads the root file through `@AGENTS.md` (but not nested ones,
      // because a CLAUDE.md exists), so only rules outside the root AGENTS.md need their own .claude/rules file.
      const coveredByImport = agentsRoot?.sources.includes(rule.file)
      if (!coveredByImport) files.push(claudeRuleFile(rule, sourceDir))
    }

    if (useAgents && agentsRoot) {
      const existing = ['CLAUDE.md', '.claude/CLAUDE.md'].find((p) => project.exists(p))
      const existingText = existing ? project.read(existing) ?? '' : ''
      if (existing && !isGenerated(existingText)) {
        claudeImport = importsAgents(existingText, existing) ? { state: 'ok', file: existing } : { state: 'missing', file: existing }
      } else {
        const path = existing ?? 'CLAUDE.md'
        const ref = path.startsWith('.claude/') ? '@../AGENTS.md' : '@AGENTS.md'
        const lines = [ref, '', '<!-- Path-specific rules live in .claude/rules/concord/ -->']
        files.push({ path, tool: 'claude', sources: [], content: seal(lines, 0, [], sourceDir) })
        claudeImport = { state: 'generated' }
      }
    }
  }

  // Copilot and Cursor: their own files only for rules AGENTS.md doesn't already deliver to them.
  if (targets.includes('copilot')) {
    const own = forTarget('copilot').filter((r) => !inAgentsMd.has(r.file))
    const global = own.filter((r) => !r.applies.length)
    if (global.length) files.push(sectionsFile(COPILOT_FILE, 'copilot', 'Copilot instructions', global.map((r) => section(r, false)), global.map((r) => r.file), sourceDir))
    for (const rule of own.filter((r) => r.applies.length)) files.push(copilotRuleFile(rule, sourceDir))
  }
  if (targets.includes('cursor')) {
    for (const rule of forTarget('cursor').filter((r) => !inAgentsMd.has(r.file))) files.push(cursorRuleFile(rule, sourceDir))
  }

  return { files, claudeImport }
}

/** Whether a generated file reaches an agent working on `file`. */
export function outputApplies(output: OutputFile, file: string): boolean {
  return !output.scope || picomatch(output.scope, { dot: true })(file)
}

export type WriteState = 'new' | 'update' | 'same' | 'conflict-handwritten' | 'conflict-edited'

export interface Plan {
  writes: { file: OutputFile; state: WriteState }[]
  deletes: string[]
  claudeImport: ClaudeImport
}

/** A nested file that lives under a sub-project with its own `.agents/rules` belongs to that sub-project's Concord. */
function ownedBySubproject(project: Project, path: string): boolean {
  for (let d = parentDir(posix.dirname(path) === '.' ? '' : posix.dirname(path)); d !== undefined; d = parentDir(d)) {
    if (d === '') return false
    if (project.dirs.has(`${d}/.agents/rules`)) return true
  }
  return false
}

/** Compares the generated output with what's on disk. Never deletes excluded or sub-project files. */
export function plan(project: Project, result: GenerateResult, exclude: string[] = []): Plan {
  const writes = result.files.map((file) => {
    const existing = project.read(file.path)
    let state: WriteState
    if (existing === undefined) state = 'new'
    else if (existing.replace(/\r\n/g, '\n') === file.content) state = 'same'
    else if (!isGenerated(existing)) state = 'conflict-handwritten'
    else if (integrity(existing) === 'edited') state = 'conflict-edited'
    else state = 'update'
    return { file, state }
  })
  const outputs = new Set(result.files.map((f) => f.path))
  const excluded = exclude.length ? picomatch(exclude, { dot: true }) : () => false
  const deletes = [...project.files].filter((p) => {
    if (outputs.has(p) || excluded(p)) return false
    const base = posix.basename(p)
    const candidate =
      p.startsWith(CLAUDE_RULES_DIR + '/') ||
      base === 'AGENTS.md' ||
      p === 'CLAUDE.md' ||
      p === '.claude/CLAUDE.md' ||
      p === COPILOT_FILE ||
      (p.startsWith(COPILOT_DIR + '/') && base.startsWith(OWN_PREFIX)) ||
      (p.startsWith(CURSOR_DIR + '/') && base.startsWith(OWN_PREFIX))
    if (!candidate || p.startsWith('.agents/')) return false
    if (ownedBySubproject(project, p)) return false
    const text = project.read(p)
    return isGenerated(text) && integrity(text!) !== 'edited'
  })
  return { writes, deletes, claudeImport: result.claudeImport }
}
