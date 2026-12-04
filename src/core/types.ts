export type Target = 'claude' | 'agents' | 'copilot' | 'cursor'
export const TARGETS: Target[] = ['claude', 'agents', 'copilot', 'cursor']

export type Severity = 'error' | 'warning' | 'info'

export interface TextEdit {
  file: string
  line: number
  start: number
  end: number
  text: string
}

export type Fix =
  | { kind: 'edit'; title: string; params?: Record<string, string>; edits: TextEdit[] }
  | { kind: 'generate' }
  | { kind: 'import' }

export type DiagCode =
  | 'frontmatter-invalid'
  | 'frontmatter-unknown-key'
  | 'frontmatter-bad-applies'
  | 'frontmatter-bad-targets'
  | 'glob-no-match'
  | 'missing-script'
  | 'missing-make-target'
  | 'wrong-package-manager'
  | 'missing-path'
  | 'broken-import'
  | 'import-not-portable'
  | 'wrong-library'
  | 'version-mismatch'
  | 'duplicate'
  | 'out-of-sync'
  | 'hand-edited'
  | 'handwritten-conflict'
  | 'missing-agents-import'
  | 'agents-only-visible'
  | 'ai'

export interface Diagnostic {
  file: string
  line: number
  start: number
  end: number
  severity: Severity
  code: DiagCode
  params: Record<string, string | number>
  fixes?: Fix[]
}

export interface Settings {
  targets: Target[]
  sourceDir: string
  /** Globs of instruction files to ignore (fixtures, examples, vendored code). */
  exclude?: string[]
}

export const DEFAULT_SETTINGS: Settings = { targets: ['claude', 'agents'], sourceDir: '.agents/rules' }
