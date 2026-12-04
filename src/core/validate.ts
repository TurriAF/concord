import { posix } from 'node:path'
import picomatch from 'picomatch'
import { extractCommands, type CommandRef } from './commands.js'
import { detect, type InstructionFile } from './detect.js'
import { generate, plan, type Plan } from './generate.js'
import { LIBRARIES, NEGATION, majorOf } from './libraries.js'
import { parseMarkdown, splitFrontmatter, type ParsedMarkdown } from './markdown.js'
import { resolveRel, type PackageManager, type Project } from './project.js'
import { effectiveTargets, loadRules, type Rule } from './rules.js'
import type { Diagnostic, Fix, Settings } from './types.js'

export interface ValidationResult {
  files: InstructionFile[]
  rules: Rule[]
  plan: Plan | null
  diagnostics: Diagnostic[]
}

const FILE_EXT = /\.(?:[cm]?[jt]sx?|json5?|md|mdx|mdc|ya?ml|toml|ini|css|scss|sass|less|html?|vue|svelte|astro|py|go|rs|java|kt|rb|php|cs|sql|prisma|sh|ps1|lock|txt|env\.\w+|xml|gradle|swift|dart|graphql|gql|proto|tf|dockerfile)$/i
const IGNORED_PATHS = /^(?:\.env(?:\.local)?|node_modules|dist|build|coverage|out|\.next|tmp|temp)(?:\/|$)/

export function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]
    dp[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return dp[b.length]
}

export function closest(name: string, options: string[]): string | undefined {
  let best: string | undefined
  let bestScore = Infinity
  for (const o of options) {
    const contains = Math.min(o.length, name.length) >= 3 && (o.includes(name) || name.includes(o))
    const d = contains ? 1 + Math.abs(o.length - name.length) / 100 : levenshtein(name, o)
    if (d < bestScore) {
      bestScore = d
      best = o
    }
  }
  return best && bestScore <= Math.max(2, Math.floor(name.length / 3)) ? best : undefined
}

function replaceFix(file: string, line: number, start: number, end: number, text: string, title: string, params: Record<string, string>): Fix {
  return { kind: 'edit', title, params, edits: [{ file, line, start, end, text }] }
}

/** Sentence of `text` that contains column `index`. */
function sentenceAt(text: string, index: number): string {
  const before = text.slice(0, index)
  const startCut = Math.max(before.lastIndexOf('. '), before.lastIndexOf('; '), before.lastIndexOf('! '), before.lastIndexOf('? '))
  const after = text.slice(index)
  const endRel = after.search(/[.;!?](?:\s|$)/)
  return text.slice(startCut === -1 ? 0 : startCut + 2, endRel === -1 ? text.length : index + endRel)
}

// ---------------------------------------------------------------------------------------------
// Individual checks
// ---------------------------------------------------------------------------------------------

function checkCommands(project: Project, file: string, md: ParsedMarkdown, out: Diagnostic[]) {
  const fileDir = commandBaseDir(file)
  const refs = extractCommands(md.codeSpans.filter((s) => !md.ignored.has(s.line)), fileDir)
  for (const ref of refs) {
    if (ref.kind === 'script') checkScript(project, file, ref, out)
    else if (ref.kind === 'make') checkMake(project, file, ref, out)
    else checkManager(project, file, ref, out)
  }
}

/** Commands in .claude/rules and root-level files run from the project root. */
function commandBaseDir(file: string): string {
  if (file.startsWith('.claude/') || file.startsWith('.agents/') || file.startsWith('.github/') || file.startsWith('.cursor/') || file.startsWith('.windsurf/') || file.startsWith('.clinerules/')) return ''
  const d = posix.dirname(file)
  return d === '.' ? '' : d
}

function checkScript(project: Project, file: string, ref: Extract<CommandRef, { kind: 'script' }>, out: Diagnostic[]) {
  let scripts: string[]
  let where: string
  if (ref.allWorkspaces) {
    scripts = [...new Set(project.packages.flatMap((p) => Object.keys(p.scripts)))]
    where = '*'
  } else if (ref.workspace) {
    const pkg = project.findPackage(ref.workspace, ref.ctxDir)
    if (!pkg) return
    scripts = Object.keys(pkg.scripts)
    where = pkg.name ?? (pkg.dir || '.')
  } else {
    const pkg = project.nearestPackage(ref.ctxDir)
    if (!pkg) return
    scripts = Object.keys(pkg.scripts)
    where = pkg.dir ? `${pkg.dir}/package.json` : 'package.json'
    // `npm start` falls back to `node server.js`.
    if (ref.script === 'start' && project.files.has(posix.join(pkg.dir, 'server.js'))) return
  }
  if (scripts.includes(ref.script)) return
  const suggestion = closest(ref.script, scripts)
  const isAlias = ref.token.text !== ref.script // `npm t` -> test: don't rewrite the alias
  out.push({
    file,
    line: ref.line,
    start: ref.token.col,
    end: ref.token.col + ref.token.text.length,
    severity: 'warning',
    code: 'missing-script',
    params: { script: ref.script, where, available: scripts.slice(0, 8).join(', ') || '—' },
    fixes: suggestion && !isAlias ? [replaceFix(file, ref.line, ref.token.col, ref.token.col + ref.token.text.length, suggestion, 'replace-with', { value: suggestion })] : undefined,
  })
}

function checkMake(project: Project, file: string, ref: Extract<CommandRef, { kind: 'make' }>, out: Diagnostic[]) {
  const targets = project.makeTargets.get(ref.makeDir)
  if (!targets || targets.has(ref.target)) return
  const suggestion = closest(ref.target, [...targets])
  out.push({
    file,
    line: ref.line,
    start: ref.token.col,
    end: ref.token.col + ref.token.text.length,
    severity: 'warning',
    code: 'missing-make-target',
    params: { target: ref.target, where: ref.makeDir ? `${ref.makeDir}/Makefile` : 'Makefile' },
    fixes: suggestion ? [replaceFix(file, ref.line, ref.token.col, ref.token.col + ref.token.text.length, suggestion, 'replace-with', { value: suggestion })] : undefined,
  })
}

function checkManager(project: Project, file: string, ref: Extract<CommandRef, { kind: 'manager' }>, out: Diagnostic[]) {
  const locks = project.nearestLockfile(ref.ctxDir)
  if (!locks || locks.length !== 1 || locks.includes(ref.manager)) return
  const expected: PackageManager = locks[0]
  const { col } = ref.token
  let replacement: string | undefined
  if (ref.sub === undefined || ['run', 'install', 'test', 'start'].includes(ref.sub)) replacement = expected
  else if (expected === 'npm' && ref.manager !== 'npm' && !['add', 'remove', 'dlx', 'exec', 'x', 'create', 'i'].includes(ref.sub)) replacement = 'npm run'
  else if (expected !== 'npm' && ref.manager === 'npm' && ref.sub === 'i') replacement = `${expected} install`
  out.push({
    file,
    line: ref.line,
    start: col,
    end: col + ref.manager.length + (replacement === `${expected} install` ? 2 : 0),
    severity: 'warning',
    code: 'wrong-package-manager',
    params: { used: ref.manager, expected },
    fixes: replacement
      ? [replaceFix(file, ref.line, col, col + ref.manager.length + (replacement === `${expected} install` ? 2 : 0), replacement, 'replace-with', { value: replacement })]
      : undefined,
  })
}

function looksLikePath(s: string): boolean {
  if (s.length < 3 || s.length > 200 || /\s/.test(s)) return false
  if (/^[a-z][\w+.-]*:\/\//i.test(s) || s.startsWith('#') || s.startsWith('--') || s.startsWith('@')) return false
  if (/[*?$<>{}|`'"()[\]=,;!]/.test(s)) return false
  if (!/^(?:\.{1,2}\/|\/)?[\w.@-]+(?:\/[\w.@-]+)*\/?$/.test(s)) return false
  const hasSlash = s.includes('/')
  const hasExt = FILE_EXT.test(s.replace(/\/$/, '')) || /^\.[\w-]+rc(?:\.\w+)?$/.test(s) || ['Makefile', 'Dockerfile', 'LICENSE', 'README'].includes(s)
  if (!hasSlash && !hasExt) return false
  // Version-like or numeric (1.2.3, 4/5)
  if (/^[\d./]+$/.test(s)) return false
  return true
}

function checkPaths(project: Project, file: string, md: ParsedMarkdown, out: Diagnostic[]) {
  const deps = project.allDeps()
  const fileDir = posix.dirname(file) === '.' ? '' : posix.dirname(file)
  for (const span of md.codeSpans) {
    if (span.block !== undefined || md.ignored.has(span.line)) continue
    const raw = span.text
    if (!looksLikePath(raw)) continue
    const firstSeg = raw.replace(/^\.\//, '').split('/')[0]
    if (deps.has(firstSeg) || deps.has(raw.split('/').slice(0, 2).join('/'))) continue // package import like `drizzle-orm/pg-core`
    if (/^(?:node|npm|pnpm|yarn|bun):/.test(raw)) continue
    const clean = raw.replace(/\/$/, '')
    if (IGNORED_PATHS.test(clean.replace(/^\.\//, ''))) continue
    if (/\.local\b/.test(clean) || /\.example$/.test(clean)) continue

    const candidates = new Set<string>()
    for (const base of [fileDir, '']) {
      const r = resolveRel(base, clean)
      if (r !== undefined) candidates.add(r)
    }
    const found = [...candidates].some((c) => project.exists(c)) || (!clean.includes('/') && project.basenames.has(clean)) || (!clean.includes('/') && project.dirs.has(clean))
    if (found) continue
    const base = posix.basename(clean)
    const sameName = [...project.files].filter((f) => posix.basename(f) === base).slice(0, 3)
    const suggestion = sameName.length === 1 ? sameName[0] : undefined
    out.push({
      file,
      line: span.line,
      start: span.start,
      end: span.start + raw.length,
      severity: 'warning',
      code: 'missing-path',
      params: { path: raw, suggestion: suggestion ?? '' },
      fixes: suggestion ? [replaceFix(file, span.line, span.start, span.start + raw.length, suggestion, 'replace-with', { value: suggestion })] : undefined,
    })
  }
}

function checkImports(project: Project, file: string, md: ParsedMarkdown, out: Diagnostic[], portable: boolean) {
  const fileDir = posix.dirname(file) === '.' ? '' : posix.dirname(file)
  const deps = project.allDeps()
  for (const { line, text } of md.prose) {
    if (md.ignored.has(line)) continue
    // Remove inline code so `@foo` inside backticks isn't treated as an import.
    const visible = text.replace(/(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, (m) => ' '.repeat(m.length))
    const re = /(^|\s)@((?:[\w.~\-/]|\\ )+)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(visible))) {
      const target = m[2].replace(/\\ /g, ' ').replace(/[.,:;)]+$/, '')
      if (!target.includes('/') && !target.includes('.')) continue
      if (target.startsWith('~')) continue
      const scope = target.split('/').slice(0, 2).join('/')
      if (deps.has(scope) || deps.has('@' + scope)) continue
      const start = m.index + m[1].length
      const end = start + 1 + target.length
      if (!portable) {
        out.push({ file, line, start, end, severity: 'info', code: 'import-not-portable', params: { target } })
        continue
      }
      const r = resolveRel(fileDir, target)
      if (r !== undefined && (project.exists(r) || project.exists(r + '.md'))) continue
      out.push({ file, line, start, end, severity: 'warning', code: 'broken-import', params: { target } })
    }
  }
}

function checkLibraries(project: Project, file: string, md: ParsedMarkdown, out: Diagnostic[]) {
  const deps = project.allDeps()
  if (!deps.size) return
  const installed = (id: string) => LIBRARIES.find((l) => l.id === id)!.packages.some((p) => deps.has(p))

  for (const { line, text } of md.prose) {
    if (md.ignored.has(line)) continue
    for (const lib of LIBRARIES) {
      // Version mismatch: "React 18" when package.json says ^19.
      if (lib.version) {
        const vre = new RegExp(lib.version.source, lib.version.flags.includes('g') ? lib.version.flags : lib.version.flags + 'g')
        let vm: RegExpExecArray | null
        while ((vm = vre.exec(text))) {
          const pkg = lib.packages.find((p) => deps.has(p))
          if (!pkg) continue
          const actual = majorOf(deps.get(pkg)!)
          const mentioned = Number(vm[1])
          if (actual === undefined || actual === mentioned) continue
          if (NEGATION.test(sentenceAt(text, vm.index))) continue
          const numStart = vm.index + vm[0].lastIndexOf(vm[1])
          out.push({
            file,
            line,
            start: vm.index,
            end: vm.index + vm[0].length,
            severity: 'warning',
            code: 'version-mismatch',
            params: { library: lib.label, mentioned, actual, range: deps.get(pkg)! },
            fixes: [replaceFix(file, line, numStart, numStart + vm[1].length, String(actual), 'replace-with', { value: `${lib.label} ${actual}` })],
          })
        }
      }

      // Wrong library: mentions Jest, but only Vitest is installed.
      if (!lib.categories.length || installed(lib.id)) continue
      const re = new RegExp(lib.pattern.source, lib.pattern.flags.includes('g') ? lib.pattern.flags : lib.pattern.flags + 'g')
      let m: RegExpExecArray | null
      while ((m = re.exec(text))) {
        const alternatives = LIBRARIES.filter((o) => o.id !== lib.id && o.categories.some((c) => lib.categories.includes(c)) && installed(o.id))
        if (!alternatives.length) continue
        const sentence = sentenceAt(text, m.index)
        if (NEGATION.test(sentence)) continue
        // "Vitest (Jest-compatible API)" mentions both on purpose.
        if (alternatives.some((a) => new RegExp(a.pattern.source, a.pattern.flags).test(sentence))) continue
        const alt = alternatives[0]
        const matched = m[0].replace(/^`|`$/g, '')
        const offset = m[0].startsWith('`') ? 1 : 0
        out.push({
          file,
          line,
          start: m.index,
          end: m.index + m[0].length,
          severity: 'warning',
          code: 'wrong-library',
          params: { mentioned: lib.label, installed: alternatives.map((a) => a.label).join(', ') },
          fixes: [replaceFix(file, line, m.index + offset, m.index + offset + matched.length, alt.label, 'replace-with', { value: alt.label })],
        })
      }
    }
  }
}

function checkGlobs(project: Project, file: string, globs: string[], text: string, key: string, out: Diagnostic[]) {
  const all = [...project.files, ...project.dirs]
  const lines = text.split(/\r?\n/)
  for (const glob of globs) {
    const isMatch = picomatch(glob, { dot: true })
    if (all.some((p) => isMatch(p))) continue
    let line = lines.findIndex((l) => l.includes(glob))
    if (line === -1) line = Math.max(0, lines.findIndex((l) => l.startsWith(key)))
    const start = Math.max(0, lines[line].indexOf(glob))
    out.push({ file, line, start, end: start + glob.length, severity: 'warning', code: 'glob-no-match', params: { glob } })
  }
}

function normalizeForDup(line: string): string {
  return line
    .toLowerCase()
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/[`*_~"'.,;:!?()[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function checkDuplicates(texts: { file: string; md: ParsedMarkdown }[], out: Diagnostic[]) {
  const seen = new Map<string, { file: string; line: number }>()
  for (const { file, md } of texts) {
    for (const { line, text } of md.prose) {
      const key = normalizeForDup(text)
      if (key.length < 30 || /^#/.test(text.trim())) continue
      const first = seen.get(key)
      if (!first) {
        seen.set(key, { file, line })
      } else if (first.file !== file) {
        const indent = text.length - text.trimStart().length
        out.push({ file, line, start: indent, end: text.length, severity: 'info', code: 'duplicate', params: { other: first.file, otherLine: first.line + 1 } })
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------

export interface ContentCheckOptions {
  /** @imports work here (Claude files) */
  importsWork: boolean
  /** @imports would be copied to tools that don't support them */
  importsLeak: boolean
}

/** Content checks for one markdown text. Exported for tests and for unsaved editor buffers. */
export function checkContent(project: Project, file: string, text: string, opts: ContentCheckOptions): { diagnostics: Diagnostic[]; md: ParsedMarkdown } {
  const fm = splitFrontmatter(text)
  const md = parseMarkdown(fm.body, fm.bodyLine)
  const out: Diagnostic[] = []
  if (md.ignoreFile) return { diagnostics: out, md }
  checkCommands(project, file, md, out)
  checkPaths(project, file, md, out)
  checkLibraries(project, file, md, out)
  if (opts.importsWork) checkImports(project, file, md, out, true)
  else if (opts.importsLeak) checkImports(project, file, md, out, false)
  return { diagnostics: out, md }
}

export function validate(project: Project, settings: Settings): ValidationResult {
  const { sourceDir, targets } = settings
  const files = detect(project, sourceDir, settings.exclude)
  const rules = loadRules(project, sourceDir)
  const diagnostics: Diagnostic[] = []
  const dupInputs: { file: string; md: ParsedMarkdown }[] = []

  // 1. Source rules
  for (const rule of rules) {
    diagnostics.push(...rule.problems)
    const text = project.read(rule.file) ?? ''
    if (rule.applies.length) checkGlobs(project, rule.file, rule.applies, text, 'applies', diagnostics)
    const ts = effectiveTargets(rule, targets)
    const { diagnostics: d, md } = checkContent(project, rule.file, text, { importsWork: false, importsLeak: ts.includes('agents') || ts.includes('claude') })
    diagnostics.push(...d)
    dupInputs.push({ file: rule.file, md })
    if (rule.targets && rule.targets.length === 1 && rule.targets[0] === 'agents' && targets.includes('claude') && !rule.applies.length) {
      diagnostics.push({ file: rule.file, line: 0, start: 0, end: 3, severity: 'info', code: 'agents-only-visible', params: {} })
    }
  }

  // 2. Hand-written instruction files (any tool)
  for (const f of files) {
    if (f.tool === 'concord' || f.generated) continue
    const text = project.read(f.path) ?? ''
    const globKey = f.path.startsWith('.claude/rules/') ? 'paths' : f.path.startsWith('.github/instructions/') ? 'applyTo' : f.path.startsWith('.cursor/rules/') ? 'globs' : undefined
    if (globKey) {
      const raw = splitFrontmatter(text).data?.[globKey]
      const list = (typeof raw === 'string' ? raw.split(',') : Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string') : []).map((s) => s.trim()).filter(Boolean)
      if (list.length) checkGlobs(project, f.path, list, text, globKey, diagnostics)
    }
    const { diagnostics: d, md } = checkContent(project, f.path, text, { importsWork: f.tool === 'claude', importsLeak: false })
    diagnostics.push(...d)
    dupInputs.push({ file: f.path, md })
  }
  checkDuplicates(dupInputs, diagnostics)

  // 3. Sync state of generated files
  let p: Plan | null = null
  if (rules.length) {
    p = plan(project, generate(project, rules, targets, sourceDir), settings.exclude)
    for (const w of p.writes) {
      if (w.state === 'update' || w.state === 'new') {
        if (w.state === 'update') diagnostics.push({ file: w.file.path, line: 0, start: 0, end: 4, severity: 'warning', code: 'out-of-sync', params: {}, fixes: [{ kind: 'generate' }] })
      } else if (w.state === 'conflict-edited') {
        diagnostics.push({ file: w.file.path, line: 0, start: 0, end: 4, severity: 'warning', code: 'hand-edited', params: { sources: w.file.sources.join(', ') || sourceDir }, fixes: [{ kind: 'generate' }] })
      } else if (w.state === 'conflict-handwritten') {
        diagnostics.push({ file: w.file.path, line: 0, start: 0, end: 4, severity: 'info', code: 'handwritten-conflict', params: {}, fixes: [{ kind: 'import' }] })
      }
    }
    for (const del of p.deletes) diagnostics.push({ file: del, line: 0, start: 0, end: 4, severity: 'warning', code: 'out-of-sync', params: {}, fixes: [{ kind: 'generate' }] })
    if (p.claudeImport.state === 'missing') {
      const file = p.claudeImport.file
      const ref = file.startsWith('.claude/') ? '@../AGENTS.md' : '@AGENTS.md'
      diagnostics.push({
        file,
        line: 0,
        start: 0,
        end: 1,
        severity: 'warning',
        code: 'missing-agents-import',
        params: { ref },
        fixes: [{ kind: 'edit', title: 'add-import', params: { value: ref }, edits: [{ file, line: 0, start: 0, end: 0, text: `${ref}\n\n` }] }],
      })
    }
  }

  return { files, rules, plan: p, diagnostics }
}
