import { BACKUP_DIR, type InstructionFile } from './detect.js'
import { splitFrontmatter, splitLines } from './markdown.js'
import type { Project } from './project.js'
import { slugify } from './rules.js'
import { yamlList } from './generate.js'

export interface ImportedRule {
  path: string
  content: string
  title: string
  applies: string[]
  from: string[]
}

export interface ImportPlan {
  rules: ImportedRule[]
  /** Original files that get moved to the backup folder. */
  originals: string[]
  /** Files Concord can't import yet (Copilot, Cursor...). */
  skipped: string[]
  /** Sections that appeared more than once (merged into one rule). */
  merged: { title: string; files: string[] }[]
  /** Sections with the same title but different text (kept both: review them). */
  similar: { title: string; files: string[] }[]
  /** Cursor rules that were "agent decides" or manual: imported as always-on rules. */
  approximated: string[]
}

interface Section {
  title: string
  body: string
  applies: string[]
  from: string
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/

const globList = (v: unknown): string[] =>
  (typeof v === 'string' ? v.split(',') : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []).map((s) => s.trim()).filter(Boolean)

/** Files that hold a single rule (frontmatter + body), as opposed to whole-project documents. */
function isRuleFile(path: string): boolean {
  return path.startsWith('.claude/rules/') || (path.startsWith('.github/instructions/') && path.endsWith('.instructions.md')) || (path.startsWith('.cursor/rules/') && path.endsWith('.mdc'))
}

function ruleFileName(path: string): string {
  return path.split('/').pop()!.replace(/\.(?:instructions\.md|mdc|md)$/, '')
}

function sectionsOf(file: InstructionFile, text: string, approximated: string[]): Section[] {
  const fm = splitFrontmatter(text)
  let applies: string[] = []
  if (file.path.startsWith('.claude/rules/')) {
    applies = globList(fm.data?.paths)
  } else if (file.path.startsWith('.github/instructions/')) {
    applies = globList(fm.data?.applyTo)
  } else if (file.path.startsWith('.cursor/rules/')) {
    applies = fm.data?.alwaysApply === true ? [] : globList(fm.data?.globs)
    if (fm.data?.alwaysApply !== true && !applies.length) approximated.push(file.path)
  } else if (file.scope) {
    applies = [`${file.scope}/**`]
  }
  // "Everything" globs mean a global rule.
  if (applies.some((g) => g === '**' || g === '**/*' || g === '*')) applies = []

  const lines = splitLines(fm.body).filter((l) => !/^\s*(?:[-*]\s+)?@(?:\.\.\/|\.\/)?(?:AGENTS|CLAUDE)\.md\s*$/.test(l))
  const fallbackTitle = isRuleFile(file.path)
    ? ruleFileName(file.path)
    : file.path === '.github/copilot-instructions.md'
      ? 'Copilot'
      : file.path === '.cursorrules'
        ? 'Cursor'
        : file.scope
          ? file.scope
          : 'General'

  const sections: Section[] = []
  let current: Section = { title: fallbackTitle, body: '', applies, from: file.path }
  let fence: string | null = null
  let sawH1 = false
  const flush = () => {
    current.body = current.body.trim()
    if (current.body) sections.push(current)
  }
  for (const line of lines) {
    const f = FENCE.exec(line)
    if (fence) {
      if (f && f[1][0] === fence) fence = null
      current.body += line + '\n'
      continue
    }
    if (f) {
      fence = f[1][0]
      current.body += line + '\n'
      continue
    }
    const h1 = /^#\s+(.+?)\s*#*\s*$/.exec(line)
    if (h1 && !sawH1 && !current.body.trim()) {
      sawH1 = true
      // A file-level heading names the preamble for rules files; for CLAUDE.md/AGENTS.md it's just a document title.
      if (isRuleFile(file.path)) current.title = h1[1]
      continue
    }
    const h2 = /^##\s+(.+?)\s*#*\s*$/.exec(line)
    if (h2) {
      flush()
      current = { title: h2[1], body: '', applies, from: file.path }
      continue
    }
    current.body += line + '\n'
  }
  flush()
  return sections
}

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

function ruleContent(title: string, applies: string[], body: string): string {
  const fm = [`title: ${JSON.stringify(title)}`]
  if (applies.length) fm.push(yamlList('applies', applies))
  return `---\n${fm.join('\n')}\n---\n\n${body.trim()}\n`
}

/** Order: root files first (AGENTS.md, then CLAUDE.md), then nested, then .claude/rules. */
function importOrder(f: InstructionFile): number {
  if (f.path === 'AGENTS.md' || f.path === '.claude/AGENTS.md') return 0
  if (f.path === 'CLAUDE.md' || f.path === '.claude/CLAUDE.md') return 1
  if (f.path === '.github/copilot-instructions.md' || f.path === '.cursorrules') return 2
  if (f.scope) return 3
  return 4
}

export function planImport(project: Project, files: InstructionFile[], sourceDir: string): ImportPlan {
  const candidates = files
    .filter((f) => f.tool !== 'concord' && !f.generated && !f.personal)
    .sort((a, b) => importOrder(a) - importOrder(b) || a.path.localeCompare(b.path))
  const importable = candidates.filter((f) => f.supported)
  const skipped = candidates.filter((f) => !f.supported).map((f) => f.path)

  const approximated: string[] = []
  const byBody = new Map<string, Section & { files: string[] }>()
  const ordered: (Section & { files: string[] })[] = []
  for (const f of importable) {
    for (const s of sectionsOf(f, project.read(f.path) ?? '', approximated)) {
      const key = normalize(s.body) + '|' + s.applies.join(',')
      const existing = byBody.get(key)
      if (existing) {
        if (!existing.files.includes(f.path)) existing.files.push(f.path)
        continue
      }
      const entry = { ...s, files: [f.path] }
      byBody.set(key, entry)
      ordered.push(entry)
    }
  }

  const usedNames = new Set<string>()
  const titles = new Map<string, string[]>()
  const rules: ImportedRule[] = ordered.map((s, i) => {
    const slug = slugify(s.title)
    let name = slug
    for (let n = 2; usedNames.has(name); n++) name = `${slug}-${n}`
    usedNames.add(name)
    const t = normalize(s.title)
    titles.set(t, [...(titles.get(t) ?? []), ...s.files])
    const prefix = String((i + 1) * 10).padStart(2, '0')
    return { path: `${sourceDir}/${prefix}-${name}.md`, content: ruleContent(s.title, s.applies, s.body), title: s.title, applies: s.applies, from: s.files }
  })

  const merged = ordered.filter((s) => s.files.length > 1).map((s) => ({ title: s.title, files: s.files }))
  const similar = [...titles.entries()]
    .filter(([t]) => ordered.filter((s) => normalize(s.title) === t).length > 1)
    .map(([t, fs]) => ({ title: ordered.find((s) => normalize(s.title) === t)!.title, files: [...new Set(fs)] }))

  return { rules, originals: importable.map((f) => f.path), skipped, merged, similar, approximated }
}

export function backupPath(original: string, stamp: string): string {
  return `${BACKUP_DIR}/${stamp}/${original}.bak`
}
