import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach } from 'vitest'
import { scanProject, type Project } from '../src/core/project.js'

const created: string[] = []

afterEach(() => {
  while (created.length) rmSync(created.pop()!, { recursive: true, force: true })
})

/** Writes a project tree to a temp dir. Objects are serialised as JSON. */
export function makeProject(tree: Record<string, string | object>): { root: string; project: Project; rescan: () => Project } {
  const root = mkdtempSync(join(tmpdir(), 'concord-'))
  created.push(root)
  for (const [path, content] of Object.entries(tree)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  }
  return { root, project: scanProject(root), rescan: () => scanProject(root) }
}

export function write(root: string, path: string, content: string) {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}
