// Launches a real VS Code with Concord loaded on a throwaway fixture project and runs suite.cjs inside it.
// Uses the locally installed VS Code when CODE_PATH is set (or found), otherwise downloads one.
import { runTests } from '@vscode/test-electron'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const work = mkdtempSync(join(tmpdir(), 'concord-e2e-'))
const workspace = join(work, 'project')
cpSync(join(here, 'fixture'), workspace, { recursive: true })
const resultFile = join(work, 'result.json')

const localCode = process.env.CODE_PATH ?? [join(process.env.LOCALAPPDATA ?? '', 'Programs/Microsoft VS Code/Code.exe')].find((p) => p && existsSync(p))

try {
  await runTests({
    vscodeExecutablePath: localCode,
    extensionDevelopmentPath: root,
    extensionTestsPath: join(here, 'suite.cjs'),
    launchArgs: [workspace, '--disable-extensions', '--skip-welcome', '--skip-release-notes', `--user-data-dir=${join(work, 'user')}`, '--locale=es'],
    extensionTestsEnv: { CONCORD_E2E_RESULT: resultFile },
  })
  const result = JSON.parse(readFileSync(resultFile, 'utf8'))
  for (const step of result.steps) console.log(`${step.ok ? '✓' : '✗'} ${step.name}${step.detail ? `\n    ${step.detail}` : ''}`)
  const failed = result.steps.filter((s) => !s.ok).length
  console.log(failed ? `\n${failed} step(s) failed` : `\nAll ${result.steps.length} steps passed`)
  process.exitCode = failed ? 1 : 0
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
