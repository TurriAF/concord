import { posix, relative } from 'node:path'
import * as vscode from 'vscode'
import { BACKUP_DIR, type InstructionFile } from '../core/detect.js'
import { plan as makePlan, generate, type Plan } from '../core/generate.js'
import { previewFor, type PreviewEntry, type PreviewTool } from '../core/preview.js'
import { backupPath, planImport } from '../core/importer.js'
import { scanProject, type Project } from '../core/project.js'
import { buildReviewPrompt, locateFindings, type ReviewInput } from '../core/review.js'
import { slugify } from '../core/rules.js'
import { TARGETS, type Diagnostic, type Fix, type Settings, type Target } from '../core/types.js'
import { validate, type ValidationResult } from '../core/validate.js'
import { ConsentError, NoProviderError, SECRET_KEY, runReview } from './ai.js'
import { diagnosticMessage, fixTitle, strings, type Lang, type Strings } from '../core/messages.js'

const CONTENT_CODES = new Set(['missing-script', 'missing-make-target', 'wrong-package-manager', 'missing-path', 'broken-import', 'import-not-portable', 'wrong-library', 'version-mismatch', 'duplicate', 'glob-no-match'])
const RELEVANT_CHANGES = /(?:^|\/)(?:package\.json|Makefile|makefile|GNUmakefile|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|CLAUDE(?:\.local)?\.md|AGENTS\.md|GEMINI\.md|\.cursorrules|\.windsurfrules|\.clinerules|[^/]+\.(?:md|mdc))$/
/** Options for programmatic use (tests, other extensions): skip confirmation dialogs. */
interface RunOptions {
  yes?: boolean
}

const IGNORED_EVENTS = /(?:^|\/)(?:node_modules|\.git|dist|build|out|coverage|\.next|\.turbo|\.cache)(?:\/|$)/

export function activate(context: vscode.ExtensionContext) {
  const concord = new Concord(context)
  context.subscriptions.push(concord)
  concord.start()
}

export function deactivate() {}

class Concord implements vscode.Disposable {
  readonly lang: Lang = vscode.env.language.toLowerCase().startsWith('es') ? 'es' : 'en'
  readonly s: Strings = strings(this.lang)
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('concord')
  private readonly aiDiagnostics = vscode.languages.createDiagnosticCollection('concord-ai')
  private readonly fixes = new Map<string, Fix[]>()
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50)
  private readonly tree = new FilesTree(this)
  private readonly preview = new PreviewTree(this)
  private readonly disposables: vscode.Disposable[] = []
  private timer: NodeJS.Timeout | undefined
  private pendingAutoGenerate = false
  project: Project | undefined
  result: ValidationResult | undefined

  constructor(private readonly context: vscode.ExtensionContext) {}

  get root(): vscode.Uri | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri
  }

  get settings(): Settings {
    const c = vscode.workspace.getConfiguration('concord')
    const targets = c.get<Target[]>('targets', ['claude', 'agents']).filter((t) => TARGETS.includes(t))
    const sourceDir = (c.get<string>('sourceDir', '.agents/rules') || '.agents/rules').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
    const exclude = c.get<string[]>('exclude', []).filter((g) => typeof g === 'string' && g.trim())
    return { targets: targets.length ? targets : ['claude', 'agents'], sourceDir, exclude }
  }

  start() {
    const reg = (id: string, fn: (...args: unknown[]) => unknown) => this.disposables.push(vscode.commands.registerCommand(id, fn))
    reg('concord.generate', (o) => this.generate(true, o as RunOptions))
    reg('concord.validate', async () => {
      this.refreshNow()
      await vscode.commands.executeCommand('workbench.actions.view.problems')
    })
    reg('concord.import', (o) => this.importExisting(o as RunOptions))
    reg('concord.init', () => this.init())
    reg('concord.newRule', () => this.newRule())
    reg('concord.review', () => this.review())
    reg('concord.setApiKey', () => this.setApiKey())
    reg('concord.clearApiKey', async () => {
      await this.context.secrets.delete(SECRET_KEY)
      vscode.window.showInformationMessage(this.s.keyCleared)
    })

    this.disposables.push(
      vscode.window.registerTreeDataProvider('concord.files', this.tree),
      vscode.window.registerTreeDataProvider('concord.preview', this.preview),
      vscode.window.onDidChangeActiveTextEditor(() => this.preview.refresh()),
      vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, new QuickFixes(this), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (this.isSourceRule(doc.uri)) this.pendingAutoGenerate = true
        const rel = this.rel(doc.uri)
        if (rel !== undefined && RELEVANT_CHANGES.test(rel)) this.schedule()
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.contentChanges.length && this.aiDiagnostics.has(e.document.uri)) this.aiDiagnostics.delete(e.document.uri)
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('concord')) this.schedule()
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.schedule()),
    )

    const watcher = vscode.workspace.createFileSystemWatcher('**/*')
    const onEvent = (structural: boolean) => (uri: vscode.Uri) => {
      const rel = this.rel(uri)
      if (rel === undefined || IGNORED_EVENTS.test(rel)) return
      if (structural || RELEVANT_CHANGES.test(rel)) this.schedule()
    }
    watcher.onDidCreate(onEvent(true), null, this.disposables)
    watcher.onDidDelete(onEvent(true), null, this.disposables)
    watcher.onDidChange(onEvent(false), null, this.disposables)
    this.disposables.push(watcher)

    this.status.command = 'workbench.view.extension.concord'
    this.refreshNow()
  }

  dispose() {
    clearTimeout(this.timer)
    for (const d of this.disposables) d.dispose()
    this.diagnostics.dispose()
    this.aiDiagnostics.dispose()
    this.status.dispose()
  }

  // -------------------------------------------------------------------------------------------
  // Paths

  rel(uri: vscode.Uri): string | undefined {
    const root = this.root
    if (!root || uri.scheme !== 'file') return undefined
    // fsPath + path.relative: case-insensitive drive letters on Windows ("c:" vs "C:").
    const r = relative(root.fsPath, uri.fsPath).split('\\').join('/')
    return r.startsWith('..') || /^[a-z]:/i.test(r) ? undefined : r
  }

  uri(rel: string): vscode.Uri {
    return vscode.Uri.joinPath(this.root!, ...rel.split('/'))
  }

  isSourceRule(uri: vscode.Uri): boolean {
    const rel = this.rel(uri)
    return !!rel && rel.startsWith(this.settings.sourceDir + '/') && rel.endsWith('.md')
  }

  // -------------------------------------------------------------------------------------------
  // Validation

  schedule() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.refreshNow(), 300)
  }

  refreshNow() {
    clearTimeout(this.timer)
    const root = this.root
    if (!root) return
    this.project = scanProject(root.fsPath)
    this.result = validate(this.project, this.settings)
    this.publish(this.result.diagnostics)
    this.tree.refresh()
    this.preview.refresh()
    this.updateStatus()
    vscode.commands.executeCommand('setContext', 'concord.hasRules', this.result.rules.length > 0)

    if (this.pendingAutoGenerate) {
      this.pendingAutoGenerate = false
      if (vscode.workspace.getConfiguration('concord').get<boolean>('generateOnSave', true)) void this.generate(false)
    }
  }

  private fixKey(uri: vscode.Uri, range: vscode.Range, code: string): string {
    return `${uri.toString()}|${range.start.line}|${range.start.character}|${code}`
  }

  private toVscode(d: Diagnostic & { endLine?: number }, uri: vscode.Uri): vscode.Diagnostic {
    const range = new vscode.Range(d.line, d.start, d.endLine ?? d.line, Math.max(d.end, d.start))
    const severity = d.severity === 'error' ? vscode.DiagnosticSeverity.Error : d.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information
    const out = new vscode.Diagnostic(range, diagnosticMessage(d, this.lang), severity)
    out.source = d.code === 'ai' ? 'Concord IA' : 'Concord'
    out.code = d.code === 'ai' ? `ai:${d.params.kind}` : d.code
    if (d.fixes?.length) this.fixes.set(this.fixKey(uri, range, String(out.code)), d.fixes)
    return out
  }

  private publish(list: Diagnostic[]) {
    for (const key of [...this.fixes.keys()]) if (!key.includes('|ai:')) this.fixes.delete(key)
    const byFile = new Map<string, vscode.Diagnostic[]>()
    for (const d of list) {
      const uri = this.uri(d.file)
      const arr = byFile.get(uri.toString()) ?? []
      arr.push(this.toVscode(d, uri))
      byFile.set(uri.toString(), arr)
    }
    this.diagnostics.clear()
    for (const [uri, diags] of byFile) this.diagnostics.set(vscode.Uri.parse(uri), diags)
  }

  fixesFor(uri: vscode.Uri, d: vscode.Diagnostic): Fix[] {
    return this.fixes.get(this.fixKey(uri, d.range, String(d.code))) ?? []
  }

  problemCount(rel: string): number {
    return this.diagnostics.get(this.uri(rel))?.length ?? 0
  }

  private updateStatus() {
    const n = this.result?.diagnostics.filter((d) => d.severity !== 'info').length ?? 0
    const hasFiles = (this.result?.files.length ?? 0) > 0
    if (!hasFiles) return this.status.hide()
    this.status.text = n ? `$(warning) Concord ${n}` : '$(check) Concord'
    this.status.tooltip = n ? this.s.statusProblems(n) : this.s.statusOk
    this.status.show()
  }

  // -------------------------------------------------------------------------------------------
  // Generate

  /** What each agent receives for the file in the active editor. */
  previewForActive(): { file?: string; tools: PreviewTool[] } {
    const editor = vscode.window.activeTextEditor
    const file = editor ? this.rel(editor.document.uri) : undefined
    if (!file || !this.project || !this.result?.rules.length) return { file, tools: [] }
    const { targets, sourceDir } = this.settings
    const result = generate(this.project, this.result.rules, targets, sourceDir)
    return { file, tools: previewFor(result, this.result.rules, targets, file) }
  }

  private currentPlan(): Plan | undefined {
    if (!this.project || !this.result?.rules.length) return undefined
    return makePlan(this.project, generate(this.project, this.result.rules, this.settings.targets, this.settings.sourceDir), this.settings.exclude)
  }

  async generate(interactive: boolean, opts: RunOptions = {}) {
    this.refreshNow()
    const p = this.currentPlan()
    if (!p) {
      if (interactive) {
        const pick = await vscode.window.showInformationMessage(this.s.noRules(this.settings.sourceDir), this.s.fixImport, this.s.createRule)
        if (pick === this.s.fixImport) await this.importExisting()
        else if (pick) await this.newRule()
      }
      return
    }

    let writes = p.writes.filter((w) => w.state === 'new' || w.state === 'update')
    const conflicts = p.writes.filter((w) => w.state === 'conflict-edited' || w.state === 'conflict-handwritten')
    if (conflicts.length) {
      if (!interactive) {
        const pick = await vscode.window.showWarningMessage(this.s.autoConflict, this.s.review)
        if (pick) await this.generate(true)
        return
      }
      const list = conflicts.map((c) => `• ${c.file.path}`).join('\n')
      const handwritten = conflicts.some((c) => c.state === 'conflict-handwritten')
      const buttons = [this.s.overwrite, this.s.skipConflicts, ...(handwritten ? [this.s.importInstead] : [])]
      const pick = opts.yes ? this.s.overwrite : await vscode.window.showWarningMessage(this.s.conflicts(list), { modal: true }, ...buttons)
      if (!pick) return
      if (pick === this.s.importInstead) return this.importExisting()
      if (pick === this.s.overwrite) writes = [...writes, ...conflicts]
    }

    for (const w of writes) await vscode.workspace.fs.writeFile(this.uri(w.file.path), Buffer.from(w.file.content, 'utf8'))
    for (const d of p.deletes) await vscode.workspace.fs.delete(this.uri(d), { useTrash: true })

    if (interactive && p.claudeImport.state === 'missing') {
      const file = p.claudeImport.file
      const ref = file.startsWith('.claude/') ? '@../AGENTS.md' : '@AGENTS.md'
      const pick = opts.yes ? this.s.add : await vscode.window.showWarningMessage(this.s.askImport(file, ref), this.s.add, this.s.notNow)
      if (pick === this.s.add) {
        const edit = new vscode.WorkspaceEdit()
        edit.insert(this.uri(file), new vscode.Position(0, 0), `${ref}\n\n`)
        await vscode.workspace.applyEdit(edit)
        await vscode.workspace.save(this.uri(file))
      }
    }

    if (interactive || writes.length || p.deletes.length) {
      const msg = writes.length || p.deletes.length ? this.s.generated(writes.length, p.deletes.length) : this.s.upToDate
      vscode.window.setStatusBarMessage(msg, 4000)
      if (interactive && !opts.yes) vscode.window.showInformationMessage(msg)
    }
    this.refreshNow()
  }

  // -------------------------------------------------------------------------------------------
  // Import / init / new rule

  async importExisting(opts: RunOptions = {}) {
    this.refreshNow()
    if (!this.project || !this.result) return
    const { sourceDir } = this.settings
    if (this.result.rules.length) {
      vscode.window.showWarningMessage(this.s.importExisting(sourceDir))
      return
    }
    const p = planImport(this.project, this.result.files, sourceDir)
    if (!p.rules.length) {
      vscode.window.showInformationMessage(this.s.importNothing + (p.skipped.length ? ' ' + this.s.importSkipped(p.skipped.join(', ')) : ''))
      return
    }
    const ok = opts.yes ? this.s.importButton : await vscode.window.showInformationMessage(this.s.importConfirm(p.rules.length, p.originals.map((o) => `• ${o}`).join('\n')), { modal: true }, this.s.importButton)
    if (ok !== this.s.importButton) return

    for (const r of p.rules) await vscode.workspace.fs.writeFile(this.uri(r.path), Buffer.from(r.content, 'utf8'))
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    for (const original of p.originals) {
      const target = this.uri(backupPath(original, stamp))
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(target, '..'))
      await vscode.workspace.fs.rename(this.uri(original), target, { overwrite: false })
    }
    await this.ensureBackupIgnoredByAgents()

    this.refreshNow()
    await this.generate(false)
    const notes = [this.s.importDone(p.rules.length)]
    if (p.merged.length) notes.push(this.s.importMerged(p.merged.map((m) => m.title).join(', ')))
    if (p.similar.length) notes.push(this.s.importSimilar(p.similar.map((m) => m.title).join(', ')))
    if (p.approximated.length) notes.push(this.s.importApproximated(p.approximated.join(', ')))
    if (p.skipped.length) notes.push(this.s.importSkipped(p.skipped.join(', ')))
    vscode.window.showInformationMessage(notes.join(' '))
    const first = await vscode.workspace.openTextDocument(this.uri(p.rules[0].path))
    await vscode.window.showTextDocument(first)
  }

  /** Backups are named *.bak so no agent picks them up; a README explains what they are. */
  private async ensureBackupIgnoredByAgents() {
    const readme = this.uri(`${BACKUP_DIR}/README.md`)
    try {
      await vscode.workspace.fs.stat(readme)
    } catch {
      const text =
        this.lang === 'es'
          ? '# Copias de seguridad de Concord\n\nAquí están las instrucciones originales que se importaron a `.agents/rules`. Puedes borrar esta carpeta cuando compruebes que todo está bien.\n'
          : '# Concord backups\n\nThese are the original instruction files imported into `.agents/rules`. Delete this folder once you have checked everything is fine.\n'
      await vscode.workspace.fs.writeFile(readme, Buffer.from(text, 'utf8'))
    }
  }

  async init() {
    this.refreshNow()
    const handwritten = this.result?.files.filter((f) => f.tool !== 'concord' && !f.generated && f.supported && !f.personal) ?? []
    if (handwritten.length) {
      const pick = await vscode.window.showInformationMessage(this.s.initExists, this.s.importButton, this.s.notNow)
      if (pick === this.s.importButton) return this.importExisting()
    }
    if (this.result?.rules.length) return this.newRule()
    const path = `${this.settings.sourceDir}/10-general.md`
    await vscode.workspace.fs.writeFile(this.uri(path), Buffer.from(this.s.exampleRule, 'utf8'))
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(this.uri(path)))
    vscode.window.showInformationMessage(this.s.initDone)
  }

  async newRule() {
    if (!this.root) return
    const name = await vscode.window.showInputBox({ prompt: this.s.newRulePrompt, placeHolder: this.s.newRulePlaceholder, validateInput: (v) => (v.trim() ? undefined : ' ') })
    if (!name) return
    this.refreshNow()
    const numbers = (this.result?.rules ?? []).map((r) => Number(/^(\d+)/.exec(posix.basename(r.file))?.[1] ?? 0))
    const next = String((Math.floor(Math.max(0, ...numbers) / 10) + 1) * 10).padStart(2, '0')
    const path = `${this.settings.sourceDir}/${next}-${slugify(name)}.md`
    const title = name.trim()[0].toUpperCase() + name.trim().slice(1)
    const content = `---\n# applies: ["src/**"]\n---\n# ${title}\n\n- \n`
    await vscode.workspace.fs.writeFile(this.uri(path), Buffer.from(content, 'utf8'))
    const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(this.uri(path)))
    const end = editor.document.lineAt(editor.document.lineCount - 2).range.end
    editor.selection = new vscode.Selection(end, end)
  }

  // -------------------------------------------------------------------------------------------
  // AI review

  async setApiKey() {
    const key = await vscode.window.showInputBox({ prompt: this.s.keyPrompt, password: true, ignoreFocusOut: true, placeHolder: 'sk-ant-…' })
    if (!key?.trim()) return
    await this.context.secrets.store(SECRET_KEY, key.trim())
    vscode.window.showInformationMessage(this.s.keySaved)
  }

  async review() {
    this.refreshNow()
    if (!this.project || !this.result) return
    const inputs: ReviewInput[] = this.result.files
      .filter((f: InstructionFile) => !f.generated)
      .map((f) => ({ path: f.path, text: this.openText(f.path) ?? this.project!.read(f.path) ?? '' }))
      .filter((i) => i.text.trim())
    if (!inputs.length) {
      vscode.window.showInformationMessage(this.s.reviewNone)
      return
    }
    const prompt = buildReviewPrompt(this.project, inputs, this.s.language)
    try {
      const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: this.s.reviewing, cancellable: true },
        (_progress, token) => runReview(this.context, prompt, token),
      )
      const located = locateFindings(result.review, inputs)
      for (const key of [...this.fixes.keys()]) if (key.includes('|ai:')) this.fixes.delete(key)
      this.aiDiagnostics.clear()
      const byFile = new Map<string, vscode.Diagnostic[]>()
      for (const d of located) {
        const uri = this.uri(d.file)
        const vd = this.toVscode(d, uri)
        vd.source = `Concord IA · ${result.provider}`
        byFile.set(uri.toString(), [...(byFile.get(uri.toString()) ?? []), vd])
      }
      for (const [uri, diags] of byFile) this.aiDiagnostics.set(vscode.Uri.parse(uri), diags)
      vscode.window.showInformationMessage(this.s.reviewDone(located.length))
      if (located.length) await vscode.commands.executeCommand('workbench.actions.view.problems')
    } catch (err) {
      if (err instanceof NoProviderError) {
        const pick = await vscode.window.showWarningMessage(this.s.noProvider, this.s.setKey)
        if (pick) await this.setApiKey()
      } else if (err instanceof ConsentError) {
        vscode.window.showWarningMessage(this.s.consentDenied)
      } else if (!(err instanceof vscode.CancellationError) && (err as Error)?.name !== 'AbortError' && !/aborted/i.test(String((err as Error)?.message))) {
        vscode.window.showErrorMessage(this.s.reviewFailed((err as Error)?.message ?? String(err)))
      }
    }
  }

  /** Text of an open (possibly unsaved) editor for this file. */
  private openText(rel: string): string | undefined {
    const uri = this.uri(rel).toString()
    return vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri)?.getText()
  }
}

// ---------------------------------------------------------------------------------------------

class QuickFixes implements vscode.CodeActionProvider {
  constructor(private readonly concord: Concord) {}

  provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = []
    for (const d of context.diagnostics) {
      if (!d.source?.startsWith('Concord')) continue
      for (const fix of this.concord.fixesFor(document.uri, d)) {
        const action = new vscode.CodeAction(fixTitle(fix, this.concord.lang), vscode.CodeActionKind.QuickFix)
        action.diagnostics = [d]
        if (fix.kind === 'edit') {
          const edit = new vscode.WorkspaceEdit()
          for (const e of fix.edits) edit.replace(this.concord.uri(e.file), new vscode.Range(e.line, e.start, e.line, e.end), e.text)
          action.edit = edit
          action.isPreferred = fix.title === 'replace-with' || fix.title === 'add-import'
        } else {
          action.command = { command: fix.kind === 'generate' ? 'concord.generate' : 'concord.import', title: fixTitle(fix, this.concord.lang) }
        }
        actions.push(action)
      }
      if (CONTENT_CODES.has(String(d.code)) && !insideFence(document, d.range.start.line)) {
        const line = document.lineAt(d.range.start.line)
        const action = new vscode.CodeAction(this.concord.s.fixIgnore, vscode.CodeActionKind.QuickFix)
        action.diagnostics = [d]
        action.edit = new vscode.WorkspaceEdit()
        action.edit.insert(document.uri, line.range.end, ' <!-- concord-ignore -->')
        actions.push(action)
      }
    }
    return actions
  }
}

function insideFence(doc: vscode.TextDocument, line: number): boolean {
  let open = false
  for (let i = 0; i < line; i++) if (/^\s{0,3}(`{3,}|~{3,})/.test(doc.lineAt(i).text)) open = !open
  return open
}

// ---------------------------------------------------------------------------------------------

type Node = { kind: 'group'; id: string; label: string; files: InstructionFile[] } | { kind: 'file'; file: InstructionFile }

class FilesTree implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>()
  readonly onDidChangeTreeData = this.emitter.event

  constructor(private readonly concord: Concord) {}

  refresh() {
    this.emitter.fire(undefined)
  }

  getChildren(node?: Node): Node[] {
    if (node?.kind === 'group') return node.files.map((file) => ({ kind: 'file', file }))
    if (node) return []
    const files = this.concord.result?.files ?? []
    const s = this.concord.s
    const groups: Node[] = [
      { kind: 'group', id: 'source', label: s.groupSource, files: files.filter((f) => f.tool === 'concord') },
      { kind: 'group', id: 'generated', label: s.groupGenerated, files: files.filter((f) => f.generated) },
      { kind: 'group', id: 'handwritten', label: s.groupHandwritten, files: files.filter((f) => f.tool !== 'concord' && !f.generated && f.supported) },
      { kind: 'group', id: 'other', label: s.groupOther, files: files.filter((f) => !f.supported) },
    ]
    return groups.filter((g) => g.kind === 'group' && g.files.length)
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const s = this.concord.s
    if (node.kind === 'group') {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded)
      item.id = `group:${node.id}`
      const problems = node.files.reduce((n, f) => n + this.concord.problemCount(f.path), 0)
      item.description = problems ? s.problems(problems) : String(node.files.length)
      return item
    }
    const f = node.file
    const uri = this.concord.uri(f.path)
    const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None)
    item.id = `file:${f.path}`
    item.label = f.tool === 'concord' ? posix.basename(f.path) : f.path
    const rule = this.concord.result?.rules.find((r) => r.file === f.path)
    const parts: string[] = []
    if (rule) {
      parts.push(rule.title)
      if (rule.applies.length) parts.push(s.applies(rule.applies.join(', ')))
      if (rule.targets) parts.push(s.onlyTargets(rule.targets.join(', ')))
    } else if (!f.supported) parts.push(f.tool)
    if (f.personal) parts.push(s.personal)
    const problems = this.concord.problemCount(f.path)
    if (problems) parts.push(`⚠ ${problems}`)
    item.description = parts.join(' · ')
    item.tooltip = f.path
    item.command = { command: 'vscode.open', title: 'Open', arguments: [uri] }
    return item
  }
}

// ---------------------------------------------------------------------------------------------

type PreviewNode = { kind: 'info'; label: string } | { kind: 'tool'; tool: PreviewTool } | { kind: 'entry'; entry: PreviewEntry }

class PreviewTree implements vscode.TreeDataProvider<PreviewNode> {
  private readonly emitter = new vscode.EventEmitter<PreviewNode | undefined>()
  readonly onDidChangeTreeData = this.emitter.event

  constructor(private readonly concord: Concord) {}

  refresh() {
    this.emitter.fire(undefined)
  }

  getChildren(node?: PreviewNode): PreviewNode[] {
    if (node?.kind === 'tool') return node.tool.entries.map((entry) => ({ kind: 'entry', entry }))
    if (node) return []
    if (!this.concord.result?.rules.length) return []
    const { file, tools } = this.concord.previewForActive()
    if (!file) return [{ kind: 'info', label: this.concord.s.previewOpenFile }]
    return tools.map((tool) => ({ kind: 'tool', tool }))
  }

  getTreeItem(node: PreviewNode): vscode.TreeItem {
    const s = this.concord.s
    if (node.kind === 'info') {
      const item = new vscode.TreeItem(node.label)
      item.iconPath = new vscode.ThemeIcon('info')
      return item
    }
    if (node.kind === 'tool') {
      const item = new vscode.TreeItem(s.toolName[node.tool.tool], vscode.TreeItemCollapsibleState.Expanded)
      item.id = `preview:${node.tool.tool}`
      item.description = s.previewCount(node.tool.entries.length)
      item.iconPath = new vscode.ThemeIcon('hubot')
      return item
    }
    const { rule, via, scoped } = node.entry
    const item = new vscode.TreeItem(rule.title)
    item.description = `${scoped ? s.previewScoped + ' · ' : ''}${via}`
    item.tooltip = `${rule.file}\n→ ${via}${scoped ? `\n${s.applies(rule.applies.join(', '))}` : ''}`
    item.iconPath = new vscode.ThemeIcon(scoped ? 'filter' : 'note')
    item.command = { command: 'vscode.open', title: 'Open', arguments: [this.concord.uri(rule.file)] }
    return item
  }
}
