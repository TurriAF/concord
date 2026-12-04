import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { generate, plan } from '../core/generate.js'
import { diagnosticMessage, type Lang } from '../core/messages.js'
import { previewFor } from '../core/preview.js'
import { scanProject } from '../core/project.js'
import { DEFAULT_SETTINGS, TARGETS, type Diagnostic, type Settings, type Target } from '../core/types.js'
import { validate } from '../core/validate.js'

declare const __VERSION__: string

const HELP = `concord ${typeof __VERSION__ === 'string' ? __VERSION__ : ''}
One source of truth for AI agent instructions (CLAUDE.md, AGENTS.md, Copilot, Cursor).

Usage:
  concord check [options]          Validate instruction files. Exits 1 on errors or warnings.
  concord generate [options]       Write the files generated from .agents/rules.
  concord preview <file> [options] Show which rules each agent receives for <file>.

Options:
  --root <dir>           Project root (default: current directory)
  --targets <list>       claude,agents,copilot,cursor (default: from .vscode/settings.json or claude,agents)
  --source-dir <dir>     Source rules folder (default: .agents/rules)
  --exclude <glob>       Ignore instruction files matching <glob> (repeatable)
  --format <fmt>         text | json | github (default: github on GitHub Actions, else text)
  --max-warnings <n>     Warnings allowed before failing (default: 0)
  --force                generate: overwrite generated files that were edited by hand
  --lang <es|en>         Message language (default: from LANG)
  -h, --help             Show this help
`

/** Reads `concord.*` from .vscode/settings.json (JSON with comments), so CLI and editor share one config. */
export function readEditorSettings(root: string): Partial<Settings> {
  let text: string
  try {
    text = readFileSync(join(root, '.vscode', 'settings.json'), 'utf8')
  } catch {
    return {}
  }
  try {
    const json = JSON.parse(stripJsonComments(text))
    const out: Partial<Settings> = {}
    if (Array.isArray(json['concord.targets'])) out.targets = json['concord.targets'].filter((t: string) => TARGETS.includes(t as Target))
    if (typeof json['concord.sourceDir'] === 'string') out.sourceDir = json['concord.sourceDir']
    if (Array.isArray(json['concord.exclude'])) out.exclude = json['concord.exclude'].filter((g: unknown) => typeof g === 'string')
    return out
  } catch {
    return {}
  }
}

export function stripJsonComments(text: string): string {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      out += c
      if (c === '\\') out += text[++i] ?? ''
      else if (c === '"') inString = false
    } else if (c === '"') {
      inString = true
      out += c
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
    } else out += c
  }
  return out.replace(/,(\s*[}\]])/g, '$1')
}

const color = (code: number) => (s: string) => (process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${s}\x1b[0m` : s)
const red = color(31)
const yellow = color(33)
const blue = color(34)
const dim = color(2)
const bold = color(1)

function format(d: Diagnostic, lang: Lang, fmt: string): string {
  const msg = diagnosticMessage(d, lang)
  if (fmt === 'github') {
    const level = d.severity === 'error' ? 'error' : d.severity === 'warning' ? 'warning' : 'notice'
    const esc = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
    return `::${level} file=${d.file},line=${d.line + 1},col=${d.start + 1},title=Concord (${d.code})::${esc(msg)}`
  }
  const sev = d.severity === 'error' ? red('error  ') : d.severity === 'warning' ? yellow('warning') : blue('info   ')
  return `${bold(`${d.file}:${d.line + 1}:${d.start + 1}`)}  ${sev}  ${msg}  ${dim(`[${d.code}]`)}`
}

export function run(argv: string[], cwd = process.cwd(), log: (s: string) => void = console.log): number {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        root: { type: 'string' },
        targets: { type: 'string' },
        'source-dir': { type: 'string' },
        exclude: { type: 'string', multiple: true },
        format: { type: 'string' },
        'max-warnings': { type: 'string' },
        force: { type: 'boolean' },
        lang: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (err) {
    log((err as Error).message)
    log(HELP)
    return 2
  }
  const { values, positionals } = parsed
  const command = positionals[0] ?? 'check'
  if (values.help || !['check', 'generate', 'preview'].includes(command)) {
    log(HELP)
    return values.help ? 0 : 2
  }

  const root = resolve(cwd, values.root ?? '.')
  const fromEditor = readEditorSettings(root)
  const targets = values.targets
    ? (values.targets.split(',').map((t) => t.trim()).filter((t) => TARGETS.includes(t as Target)) as Target[])
    : fromEditor.targets?.length
      ? fromEditor.targets
      : DEFAULT_SETTINGS.targets
  const settings: Settings = {
    targets,
    sourceDir: (values['source-dir'] ?? fromEditor.sourceDir ?? DEFAULT_SETTINGS.sourceDir).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''),
    exclude: [...(fromEditor.exclude ?? []), ...(values.exclude ?? [])],
  }
  const lang: Lang = values.lang === 'es' || values.lang === 'en' ? values.lang : /^es/i.test(process.env.LANG ?? process.env.LC_ALL ?? '') ? 'es' : 'en'
  const fmt = values.format ?? (process.env.GITHUB_ACTIONS === 'true' ? 'github' : 'text')

  const project = scanProject(root)
  const result = validate(project, settings)

  if (command === 'preview') {
    const file = positionals[1]?.replace(/\\/g, '/').replace(/^\.\//, '')
    if (!file) {
      log('Usage: concord preview <file>')
      return 2
    }
    const tools = previewFor(generate(project, result.rules, settings.targets, settings.sourceDir), result.rules, settings.targets, file)
    if (fmt === 'json') {
      log(JSON.stringify(tools.map((t) => ({ tool: t.tool, rules: t.entries.map((e) => ({ title: e.rule.title, source: e.rule.file, via: e.via, scoped: e.scoped })) })), null, 2))
      return 0
    }
    for (const t of tools) {
      log(bold(t.tool))
      if (!t.entries.length) log(dim('  (no rules)'))
      for (const e of t.entries) log(`  ${e.rule.title} ${dim(`← ${e.rule.file} via ${e.via}${e.scoped ? ' (by path)' : ''}`)}`)
    }
    return 0
  }

  if (command === 'generate') {
    if (!result.rules.length) {
      log(`No rules in ${settings.sourceDir}. Create one first (or use the VS Code extension's import).`)
      return 1
    }
    const p = plan(project, generate(project, result.rules, settings.targets, settings.sourceDir), settings.exclude)
    const conflicts = p.writes.filter((w) => w.state === 'conflict-edited' || w.state === 'conflict-handwritten')
    const blocked = conflicts.filter((w) => w.state === 'conflict-handwritten' || !values.force)
    for (const w of blocked) log(`${yellow('skip')}  ${w.file.path}  ${dim(w.state === 'conflict-handwritten' ? '(written by hand: import it first)' : '(edited by hand: use --force)')}`)
    const writes = p.writes.filter((w) => w.state === 'new' || w.state === 'update' || (w.state === 'conflict-edited' && values.force))
    for (const w of writes) {
      const full = join(root, w.file.path)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, w.file.content)
      log(`${w.state === 'new' ? 'create' : 'update'}  ${w.file.path}`)
    }
    for (const d of p.deletes) {
      rmSync(join(root, d))
      log(`delete  ${d}`)
    }
    if (p.claudeImport.state === 'missing') log(yellow(`${p.claudeImport.file} doesn't import AGENTS.md: add a line "@AGENTS.md" so Claude Code reads the shared rules.`))
    if (!writes.length && !p.deletes.length && !blocked.length) log('Everything is up to date.')
    return blocked.length ? 1 : 0
  }

  // check
  const diagnostics = result.diagnostics
  if (fmt === 'json') {
    log(JSON.stringify(diagnostics.map((d) => ({ ...d, line: d.line + 1, column: d.start + 1, message: diagnosticMessage(d, lang) })), null, 2))
  } else {
    for (const d of [...diagnostics].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)) log(format(d, lang, fmt))
  }
  const errors = diagnostics.filter((d) => d.severity === 'error').length
  const warnings = diagnostics.filter((d) => d.severity === 'warning').length
  const maxWarnings = Number(values['max-warnings'] ?? 0)
  if (fmt === 'text') {
    log('')
    log(errors || warnings ? `${result.files.length} files, ${red(`${errors} errors`)}, ${yellow(`${warnings} warnings`)}` : `${result.files.length} files checked, no problems.`)
  }
  return errors > 0 || warnings > maxWarnings ? 1 : 0
}
