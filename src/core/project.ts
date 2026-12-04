import { readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'

/** Package managers we recognise from lockfiles and commands. */
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

export interface PackageInfo {
  /** Directory relative to the project root, posix style ('' = root). */
  dir: string
  name?: string
  scripts: Record<string, string>
  deps: Record<string, string>
}

export interface Project {
  root: string
  files: Set<string>
  dirs: Set<string>
  basenames: Set<string>
  packages: PackageInfo[]
  /** dir -> Makefile targets */
  makeTargets: Map<string, Set<string>>
  /** dir -> package managers whose lockfile lives there */
  lockfiles: Map<string, PackageManager[]>
  truncated: boolean
  read(rel: string): string | undefined
  exists(rel: string): boolean
  /** Union of every dependency declared in any package.json. */
  allDeps(): Map<string, string>
  nearestPackage(dir: string): PackageInfo | undefined
  findPackage(spec: string, fromDir: string): PackageInfo | undefined
  nearestLockfile(dir: string): PackageManager[] | undefined
}

const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.svelte-kit',
  '.turbo', '.cache', '.vercel', '.netlify', '.output', 'target', 'vendor', '__pycache__', '.venv', 'venv',
  '.vscode-test', '.idea', '.gradle',
])
const MAX_FILES = 30_000

const LOCKFILES: Record<string, PackageManager> = {
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'bun.lockb': 'bun',
  'bun.lock': 'bun',
}

export function parentDir(dir: string): string | undefined {
  if (dir === '') return undefined
  const p = posix.dirname(dir)
  return p === '.' ? '' : p
}

/** Normalises a path relative to `from` into a project-relative posix path, or undefined if it escapes the root. */
export function resolveRel(from: string, target: string): string | undefined {
  const cleaned = target.replace(/\\/g, '/').replace(/^["']|["']$/g, '')
  const joined = cleaned.startsWith('/') ? cleaned.slice(1) : posix.join(from || '.', cleaned)
  const norm = posix.normalize(joined).replace(/\/$/, '')
  if (norm === '.' ) return ''
  if (norm.startsWith('..')) return undefined
  return norm
}

function parseMakeTargets(text: string): Set<string> {
  const targets = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_.\-/%]+(?:\s+[A-Za-z0-9_.\-/%]+)*)\s*:(?![=:])/.exec(line)
    if (!m) continue
    for (const t of m[1].split(/\s+/)) if (!t.startsWith('.')) targets.add(t)
  }
  return targets
}

function parsePackage(dir: string, text: string): PackageInfo | undefined {
  try {
    const json = JSON.parse(text)
    if (!json || typeof json !== 'object') return undefined
    const deps: Record<string, string> = {}
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const block = json[key]
      if (block && typeof block === 'object') for (const [n, v] of Object.entries(block)) deps[n] = String(v)
    }
    const scripts: Record<string, string> = {}
    if (json.scripts && typeof json.scripts === 'object') for (const [n, v] of Object.entries(json.scripts)) scripts[n] = String(v)
    return { dir, name: typeof json.name === 'string' ? json.name : undefined, scripts, deps }
  } catch {
    return undefined
  }
}

/** Walks the project once and indexes everything the validators need. */
export function scanProject(root: string): Project {
  const files = new Set<string>()
  const dirs = new Set<string>([''])
  const basenames = new Set<string>()
  const packages: PackageInfo[] = []
  const makeTargets = new Map<string, Set<string>>()
  const lockfiles = new Map<string, PackageManager[]>()
  let truncated = false

  const stack: string[] = ['']
  while (stack.length) {
    const dir = stack.pop()!
    let entries
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue
        dirs.add(rel)
        stack.push(rel)
      } else if (entry.isFile()) {
        if (files.size >= MAX_FILES) {
          truncated = true
          continue
        }
        files.add(rel)
        basenames.add(entry.name)
        if (entry.name === 'package.json') {
          const pkg = parsePackage(dir, safeRead(join(root, rel)) ?? '')
          if (pkg) packages.push(pkg)
        } else if (entry.name === 'Makefile' || entry.name === 'makefile' || entry.name === 'GNUmakefile') {
          makeTargets.set(dir, parseMakeTargets(safeRead(join(root, rel)) ?? ''))
        } else if (LOCKFILES[entry.name]) {
          const list = lockfiles.get(dir) ?? []
          if (!list.includes(LOCKFILES[entry.name])) list.push(LOCKFILES[entry.name])
          lockfiles.set(dir, list)
        }
      }
    }
  }
  packages.sort((a, b) => a.dir.length - b.dir.length)

  let depsCache: Map<string, string> | undefined
  const project: Project = {
    root,
    files,
    dirs,
    basenames,
    packages,
    makeTargets,
    lockfiles,
    truncated,
    read: (rel) => safeRead(join(root, rel)),
    exists: (rel) => rel === '' || files.has(rel) || dirs.has(rel),
    allDeps() {
      if (!depsCache) {
        depsCache = new Map()
        for (const p of packages) for (const [n, v] of Object.entries(p.deps)) if (!depsCache.has(n)) depsCache.set(n, v)
      }
      return depsCache
    },
    nearestPackage(dir) {
      for (let d: string | undefined = dir; d !== undefined; d = parentDir(d)) {
        const pkg = packages.find((p) => p.dir === d)
        if (pkg) return pkg
      }
      return undefined
    },
    findPackage(spec, fromDir) {
      const byName = packages.find((p) => p.name === spec)
      if (byName) return byName
      const rel = resolveRel(fromDir, spec)
      return packages.find((p) => p.dir === rel) ?? packages.find((p) => p.dir === resolveRel('', spec))
    },
    nearestLockfile(dir) {
      for (let d: string | undefined = dir; d !== undefined; d = parentDir(d)) {
        const l = lockfiles.get(d)
        if (l) return l
      }
      return undefined
    },
  }
  return project
}

function safeRead(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}
