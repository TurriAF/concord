import { posix } from 'node:path'
import { splitFrontmatter, splitLines } from './markdown.js'
import type { Project } from './project.js'
import { TARGETS, type Diagnostic, type Target } from './types.js'
import { naturalCompare } from './detect.js'

export interface Rule {
  id: string
  file: string
  title: string
  applies: string[]
  /** Explicit targets from frontmatter, or null to use the workspace default. */
  targets: Target[] | null
  body: string
  bodyLine: number
  problems: Diagnostic[]
}

const KNOWN_KEYS = new Set(['title', 'applies', 'targets', 'description'])

export function slugify(text: string): string {
  return (
    text
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'rule'
  )
}

function humanize(id: string): string {
  const s = id.replace(/^\d+[-_]/, '').replace(/[-_]+/g, ' ').trim()
  return s ? s[0].toUpperCase() + s.slice(1) : id
}

function keyLine(text: string, key: string): number {
  const i = splitLines(text).findIndex((l) => l.startsWith(`${key}:`))
  return i === -1 ? 0 : i
}

export function parseRule(file: string, text: string, sourceDir = ''): Rule {
  const problems: Diagnostic[] = []
  const fm = splitFrontmatter(text)
  const data = fm.data ?? {}
  if (fm.error) {
    problems.push({ file, line: 0, start: 0, end: 3, severity: 'error', code: 'frontmatter-invalid', params: { error: fm.error } })
  }

  for (const key of Object.keys(data)) {
    if (!KNOWN_KEYS.has(key)) {
      const line = keyLine(text, key)
      problems.push({ file, line, start: 0, end: key.length, severity: 'warning', code: 'frontmatter-unknown-key', params: { key } })
    }
  }

  let applies: string[] = []
  if (data.applies !== undefined) {
    const raw = data.applies
    const list = typeof raw === 'string' ? raw.split(',').map((s) => s.trim()) : Array.isArray(raw) ? raw : null
    if (!list || list.some((v) => typeof v !== 'string' || !v.trim())) {
      problems.push({ file, line: keyLine(text, 'applies'), start: 0, end: 7, severity: 'error', code: 'frontmatter-bad-applies', params: {} })
    } else applies = (list as string[]).map((s) => s.trim().replace(/^\.\//, ''))
  }

  let targets: Target[] | null = null
  if (data.targets !== undefined) {
    const raw = data.targets
    const list = typeof raw === 'string' ? raw.split(',').map((s) => s.trim()) : Array.isArray(raw) ? raw : null
    const bad = !list ? ['?'] : list.filter((t) => !TARGETS.includes(t as Target))
    if (!list || bad.length) {
      problems.push({ file, line: keyLine(text, 'targets'), start: 0, end: 7, severity: 'error', code: 'frontmatter-bad-targets', params: { values: bad.join(', '), allowed: TARGETS.join(', ') } })
    } else targets = list as Target[]
  }

  let body = fm.body
  let bodyLine = fm.bodyLine
  let title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : ''
  // A leading "# Heading" becomes the title (and is removed from the body) when there's no explicit title.
  const lines = splitLines(body)
  const firstContent = lines.findIndex((l) => l.trim() !== '')
  if (firstContent !== -1) {
    const h1 = /^#\s+(.+?)\s*#*\s*$/.exec(lines[firstContent])
    if (h1) {
      if (!title) title = h1[1]
      lines.splice(0, firstContent + 1)
      bodyLine += firstContent + 1
      body = lines.join('\n')
    }
  }
  const relName = sourceDir && file.startsWith(sourceDir + '/') ? file.slice(sourceDir.length + 1) : posix.basename(file)
  const id = slugify(relName.replace(/\.md$/i, ''))
  if (!title) title = humanize(posix.basename(file).replace(/\.md$/i, ''))

  // Trim leading blank lines, keeping line numbers in sync for diagnostics.
  const bodyLines = splitLines(body)
  let lead = 0
  while (lead < bodyLines.length && bodyLines[lead].trim() === '') lead++
  body = bodyLines.slice(lead).join('\n').replace(/\s+$/, '')
  bodyLine += lead

  return { id, file, title, applies, targets, body, bodyLine, problems }
}

export function loadRules(project: Project, sourceDir: string): Rule[] {
  const files = [...project.files]
    .filter((f) => f.startsWith(sourceDir + '/') && f.toLowerCase().endsWith('.md'))
    .sort(naturalCompare)
  return files.map((f) => parseRule(f, project.read(f) ?? '', sourceDir))
}

export function effectiveTargets(rule: Rule, workspace: Target[]): Target[] {
  return (rule.targets ?? workspace).filter((t) => workspace.includes(t))
}
