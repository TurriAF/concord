import type { CodeSpan } from './markdown.js'
import { resolveRel, type PackageManager } from './project.js'

interface Token {
  text: string
  /** Column in the source line. */
  col: number
}

export type CommandRef =
  | {
      kind: 'script'
      manager: PackageManager
      script: string
      /** Workspace selector (-w, --filter, yarn workspace <name>...). */
      workspace?: string
      allWorkspaces?: boolean
      ctxDir: string
      line: number
      token: Token
    }
  | { kind: 'make'; target: string; makeDir: string; line: number; token: Token }
  | {
      kind: 'manager'
      manager: PackageManager
      /** First positional argument (run, install, a script name...). */
      sub?: string
      ctxDir: string
      line: number
      token: Token
    }

const SHELL_LANGS = new Set(['', 'sh', 'bash', 'shell', 'console', 'zsh', 'fish', 'powershell', 'ps1', 'pwsh', 'cmd', 'bat', 'terminal', 'shell-session', 'shellsession'])
const MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])

const NPM_SCRIPT_ALIASES: Record<string, string> = { test: 'test', t: 'test', tst: 'test', start: 'start', stop: 'stop', restart: 'restart' }
const NPM_RUN = new Set(['run', 'run-script', 'rum', 'urn'])

const PNPM_BUILTINS = new Set([
  'add', 'install', 'i', 'remove', 'rm', 'uninstall', 'un', 'update', 'up', 'upgrade', 'link', 'ln', 'unlink', 'import', 'rebuild', 'rb', 'prune',
  'fetch', 'patch', 'patch-commit', 'audit', 'list', 'ls', 'outdated', 'why', 'licenses', 'exec', 'dlx', 'create', 'init', 'publish', 'pack',
  'store', 'root', 'bin', 'config', 'c', 'setup', 'env', 'deploy', 'doctor', 'server', 'help', 'dedupe', 'approve-builds', 'self-update', 'cat-file', 'cat-index', 'find-hash', 'ci', 'install-test', 'it',
])
const YARN_BUILTINS = new Set([
  'add', 'install', 'remove', 'upgrade', 'up', 'upgrade-interactive', 'info', 'init', 'why', 'workspaces', 'dlx', 'exec', 'node', 'set', 'config',
  'cache', 'version', 'pack', 'publish', 'npm', 'login', 'logout', 'link', 'unlink', 'global', 'bin', 'constraints', 'explain', 'plugin', 'rebuild',
  'patch', 'patch-commit', 'search', 'stage', 'dedupe', 'create', 'outdated', 'audit', 'list', 'licenses', 'import', 'help', 'check', 'autoclean', 'generate-lock-entry', 'owner', 'tag', 'team', 'policies',
])
const BUN_BUILTINS = new Set(['add', 'a', 'install', 'i', 'remove', 'rm', 'update', 'upgrade', 'x', 'build', 'create', 'init', 'pm', 'link', 'unlink', 'test', 'publish', 'outdated', 'patch', 'repl', 'exec', 'audit', 'info', 'why'])

/** Flags that take a value. */
const VALUE_FLAGS = new Set(['-w', '--workspace', '--prefix', '-C', '--dir', '--filter', '-F', '--cwd', '--registry', '--loglevel', '--userconfig', '--cache', '--tag'])
const ALL_WS_FLAGS = new Set(['-ws', '--workspaces', '-r', '--recursive', '-A', '--all'])

function tokenize(text: string, start: number): Token[] {
  const tokens: Token[] = []
  const re = /"[^"]*"|'[^']*'|[^\s]+/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) tokens.push({ text: m[0], col: start + m.index })
  return tokens
}

function unquote(s: string): string {
  return s.replace(/^["']|["']$/g, '')
}

function splitSegments(tokens: Token[]): Token[][] {
  const segments: Token[][] = [[]]
  for (const t of tokens) {
    if (['&&', '||', ';', '|', '&'].includes(t.text)) {
      segments.push([])
      continue
    }
    if (t.text.endsWith(';') && t.text.length > 1) {
      segments[segments.length - 1].push({ text: t.text.slice(0, -1), col: t.col })
      segments.push([])
      continue
    }
    segments[segments.length - 1].push(t)
  }
  return segments.filter((s) => s.length)
}

/** Something that can't be checked statically ($VAR, <placeholder>, {braces}). */
function dynamic(s: string): boolean {
  return /[$<>{}*`()[\]]/.test(s) || s.includes('...')
}

function parseManager(manager: PackageManager, args: Token[], ctxDir: string, line: number, managerToken: Token, out: CommandRef[]) {
  let workspace: string | undefined
  let allWorkspaces = false
  let dir = ctxDir
  const positional: Token[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const [flag, inline] = a.text.startsWith('-') ? a.text.split(/=(.*)/s) : [a.text, undefined]
    if (a.text === '--') {
      break
    } else if (ALL_WS_FLAGS.has(flag)) {
      allWorkspaces = true
    } else if (VALUE_FLAGS.has(flag)) {
      const value = inline ?? args[++i]?.text
      if (!value) continue
      if (['-w', '--workspace', '--filter', '-F'].includes(flag)) workspace = unquote(value)
      else if (['--prefix', '-C', '--dir', '--cwd'].includes(flag)) dir = resolveRel(ctxDir, unquote(value)) ?? dir
    } else if (a.text.startsWith('-')) {
      continue
    } else positional.push(a)
  }

  const sub = positional[0]
  out.push({ kind: 'manager', manager, sub: sub?.text, ctxDir: dir, line, token: managerToken })
  if (!sub) return

  let scriptToken: Token | undefined
  let scriptName: string | undefined
  const s = sub.text
  if (manager === 'npm') {
    if (NPM_RUN.has(s)) scriptToken = positional[1]
    else if (NPM_SCRIPT_ALIASES[s]) {
      scriptToken = sub
      scriptName = NPM_SCRIPT_ALIASES[s]
    }
  } else if (s === 'run') {
    scriptToken = positional[1]
  } else if (manager === 'yarn' && s === 'workspace') {
    workspace = positional[1] && unquote(positional[1].text)
    scriptToken = positional[2]
    if (scriptToken && YARN_BUILTINS.has(scriptToken.text)) scriptToken = undefined
  } else {
    const builtins = manager === 'pnpm' ? PNPM_BUILTINS : manager === 'yarn' ? YARN_BUILTINS : BUN_BUILTINS
    if (!builtins.has(s) && !/[./\\]/.test(s)) scriptToken = sub
  }

  if (!scriptToken) return
  const name = scriptName ?? unquote(scriptToken.text)
  if (!name || dynamic(name)) return
  out.push({ kind: 'script', manager, script: name, workspace, allWorkspaces, ctxDir: dir, line, token: scriptToken })
}

/**
 * Extracts package-manager and make invocations from code spans.
 * `fileDir` is where commands run by default (the instruction file's directory).
 */
export function extractCommands(spans: CodeSpan[], fileDir: string): CommandRef[] {
  const out: CommandRef[] = []
  const blockDirs = new Map<number, string>()

  for (const span of spans) {
    if (span.block !== undefined && span.lang !== undefined && !SHELL_LANGS.has(span.lang)) continue
    // Strip prompt markers ("$ npm test", "> npm test", "PS> npm test").
    const prompt = /^(?:\$|>|PS>|PS [^>]*>)\s+/.exec(span.text)
    const text = prompt ? span.text.slice(prompt[0].length) : span.text
    if (span.block !== undefined && text.startsWith('#')) continue
    const start = span.start + (prompt ? prompt[0].length : 0)

    let ctxDir = span.block !== undefined ? blockDirs.get(span.block) ?? fileDir : fileDir
    for (const segment of splitSegments(tokenize(text, start))) {
      let tokens = segment
      while (tokens.length && /^[A-Z_][A-Z0-9_]*=/.test(tokens[0].text)) tokens = tokens.slice(1)
      if (tokens[0]?.text === 'sudo') tokens = tokens.slice(1)
      const [head, ...args] = tokens
      if (!head) continue
      if (head.text === 'cd' && args[0] && !dynamic(args[0].text)) {
        const next = resolveRel(ctxDir, unquote(args[0].text))
        if (next !== undefined) ctxDir = next
        continue
      }
      if (MANAGERS.has(head.text)) {
        parseManager(head.text as PackageManager, args, ctxDir, span.line, head, out)
      } else if (head.text === 'make') {
        let makeDir = ctxDir
        for (let i = 0; i < args.length; i++) {
          const a = args[i]
          if (a.text === '-C' && args[i + 1]) {
            makeDir = resolveRel(ctxDir, unquote(args[++i].text)) ?? makeDir
          } else if (!a.text.startsWith('-') && !a.text.includes('=') && !dynamic(a.text)) {
            out.push({ kind: 'make', target: a.text, makeDir, line: span.line, token: a })
          }
        }
      }
    }
    if (span.block !== undefined) blockDirs.set(span.block, ctxDir)
  }
  return out
}
