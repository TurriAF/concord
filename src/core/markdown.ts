import { parse as parseYaml } from 'yaml'

/** A piece of code found in markdown: an inline `code span` or one line of a fenced block. */
export interface CodeSpan {
  line: number
  /** Column where `text` starts. */
  start: number
  text: string
  /** Fenced block id, or undefined for inline spans. Lines in the same block share shell state (cd). */
  block?: number
  /** Info string of the fence (e.g. 'bash'). */
  lang?: string
}

export interface ProseLine {
  line: number
  text: string
}

export interface Frontmatter {
  data: Record<string, unknown> | null
  error?: string
  /** Line index (0-based) where the body starts. */
  bodyLine: number
  body: string
}

export interface ParsedMarkdown {
  lines: string[]
  codeSpans: CodeSpan[]
  prose: ProseLine[]
  ignored: Set<number>
  ignoreFile: boolean
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+-]*)/
const INLINE = /(`+)(?!`)(.+?)(?<!`)\1(?!`)/g

export function splitLines(text: string): string[] {
  return text.split(/\r?\n/)
}

export function splitFrontmatter(text: string): Frontmatter {
  const lines = splitLines(text)
  if (lines[0]?.trim() !== '---') return { data: null, bodyLine: 0, body: text }
  const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l))
  if (end === -1) return { data: null, error: 'unterminated', bodyLine: 0, body: text }
  const raw = lines.slice(1, end).join('\n')
  const body = lines.slice(end + 1).join('\n')
  try {
    const data = raw.trim() ? parseYaml(raw) : {}
    if (data !== null && (typeof data !== 'object' || Array.isArray(data))) return { data: null, error: 'not-object', bodyLine: end + 1, body }
    return { data: (data ?? {}) as Record<string, unknown>, bodyLine: end + 1, body }
  } catch (err) {
    return { data: null, error: (err as Error).message.split('\n')[0], bodyLine: end + 1, body }
  }
}

/**
 * Parses markdown just enough for validation: code spans, fenced command lines and prose lines.
 * `firstLine` offsets every reported line (used when the text is a body after frontmatter).
 */
export function parseMarkdown(text: string, firstLine = 0): ParsedMarkdown {
  const lines = splitLines(text)
  const codeSpans: CodeSpan[] = []
  const prose: ProseLine[] = []
  const ignored = new Set<number>()
  let ignoreFile = false
  let fence: { char: string; len: number; id: number; lang: string } | null = null
  let blockId = 0
  let inHtmlComment = false

  lines.forEach((raw, i) => {
    const line = i + firstLine
    if (/concord-ignore-file/.test(raw)) ignoreFile = true
    if (/concord-ignore-next-line/.test(raw)) ignored.add(line + 1)
    else if (/concord-ignore(?!-)/.test(raw)) ignored.add(line)

    const fenceMatch = FENCE.exec(raw)
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence.char && fenceMatch[1].length >= fence.len && !fenceMatch[2]) {
        fence = null
        return
      }
      const indent = raw.length - raw.trimStart().length
      if (raw.trim()) codeSpans.push({ line, start: indent, text: raw.slice(indent), block: fence.id, lang: fence.lang })
      return
    }
    if (fenceMatch) {
      fence = { char: fenceMatch[1][0], len: fenceMatch[1].length, id: ++blockId, lang: fenceMatch[2].toLowerCase() }
      return
    }

    // Skip HTML comments in prose (they're notes for humans/tools, not instructions).
    let visible = raw
    if (inHtmlComment) {
      const close = visible.indexOf('-->')
      if (close === -1) return
      visible = ' '.repeat(close + 3) + visible.slice(close + 3)
      inHtmlComment = false
    }
    visible = visible.replace(/<!--.*?-->/g, (m) => ' '.repeat(m.length))
    const open = visible.indexOf('<!--')
    if (open !== -1) {
      visible = visible.slice(0, open)
      inHtmlComment = true
    }

    prose.push({ line, text: visible })
    INLINE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = INLINE.exec(visible))) {
      const inner = m[2]
      const leading = inner.length - inner.trimStart().length
      codeSpans.push({ line, start: m.index + m[1].length + leading, text: inner.trim() })
    }
  })

  return { lines, codeSpans, prose, ignored, ignoreFile }
}

/** Shifts markdown headings (outside fences) so the shallowest becomes `minLevel`. */
export function demoteHeadings(body: string, minLevel: number): string {
  const lines = splitLines(body)
  let fence: string | null = null
  let shallowest = 7
  const isHeading: boolean[] = []
  for (const [i, l] of lines.entries()) {
    const f = FENCE.exec(l)
    if (fence) {
      if (f && f[1][0] === fence) fence = null
      isHeading[i] = false
      continue
    }
    if (f) {
      fence = f[1][0]
      isHeading[i] = false
      continue
    }
    const h = /^(#{1,6})\s/.exec(l)
    isHeading[i] = !!h
    if (h) shallowest = Math.min(shallowest, h[1].length)
  }
  if (shallowest >= minLevel || shallowest === 7) return body
  const shift = minLevel - shallowest
  return lines
    .map((l, i) => (isHeading[i] ? '#'.repeat(Math.min(6, (/^#+/.exec(l)![0].length) + shift)) + l.replace(/^#+/, '') : l))
    .join('\n')
}

/** Removes concord-ignore comments so they don't leak into generated files. */
export function stripConcordComments(body: string): string {
  return body
    .split(/\r?\n/)
    .filter((l) => !/^\s*<!--\s*concord-ignore[\w-]*\s*-->\s*$/.test(l))
    .map((l) => l.replace(/\s*<!--\s*concord-ignore[\w-]*\s*-->/g, ''))
    .join('\n')
}
