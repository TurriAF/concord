import type { DiagCode, Diagnostic, Fix } from './types.js'

export type Lang = 'es' | 'en'
type P = Record<string, string | number>
type Msg = (p: P) => string

const DIAG: Record<Lang, Record<DiagCode, Msg>> = {
  es: {
    'frontmatter-invalid': (p) => `La cabecera YAML no es válida: ${p.error}`,
    'frontmatter-unknown-key': (p) => `Clave desconocida «${p.key}». Concord entiende: title, applies, targets, description.`,
    'frontmatter-bad-applies': () => '«applies» debe ser una lista de globs, por ejemplo ["src/api/**"].',
    'frontmatter-bad-targets': (p) => `Destinos no válidos: ${p.values}. Usa: ${p.allowed}.`,
    'glob-no-match': (p) => `El patrón «${p.glob}» no coincide con ningún archivo: la regla nunca se aplicará.`,
    'missing-script': (p) => `El script «${p.script}» no existe en ${p.where}. Disponibles: ${p.available}.`,
    'missing-make-target': (p) => `El objetivo «${p.target}» no existe en ${p.where}.`,
    'wrong-package-manager': (p) => `Este proyecto usa ${p.expected} (por su lockfile), pero aquí se indica ${p.used}.`,
    'missing-path': (p) => `«${p.path}» no existe en el proyecto.${p.suggestion ? ` ¿Quizá ${p.suggestion}?` : ''}`,
    'broken-import': (p) => `La importación @${p.target} apunta a un archivo que no existe.`,
    'import-not-portable': (p) => `@${p.target} solo funciona en Claude Code (en CLAUDE.md). En AGENTS.md se verá como texto.`,
    'wrong-library': (p) => `Se menciona ${p.mentioned}, pero no está instalado. El proyecto usa ${p.installed}.`,
    'version-mismatch': (p) => `Dice ${p.library} ${p.mentioned}, pero package.json tiene ${p.range} (v${p.actual}).`,
    duplicate: (p) => `Instrucción duplicada en ${p.other}:${p.otherLine}. Mantenla en un solo sitio.`,
    'out-of-sync': () => 'Archivo generado desactualizado respecto a las reglas fuente. Regenera con Concord.',
    'hand-edited': (p) => `Este archivo lo genera Concord y se ha editado a mano: los cambios se perderán al regenerar. Edita ${p.sources}.`,
    'handwritten-conflict': () => 'Concord quiere generar este archivo, pero está escrito a mano. Importa su contenido a las reglas fuente.',
    'missing-agents-import': (p) => `Claude Code ignora AGENTS.md cuando existe CLAUDE.md. Añade «${p.ref}» para que lea las reglas comunes.`,
    'agents-only-visible': () => 'Esta regla es solo para AGENTS.md, pero Claude Code también la leerá porque CLAUDE.md importa AGENTS.md.',
    ai: (p) => String(p.message),
  },
  en: {
    'frontmatter-invalid': (p) => `Invalid YAML frontmatter: ${p.error}`,
    'frontmatter-unknown-key': (p) => `Unknown key "${p.key}". Concord understands: title, applies, targets, description.`,
    'frontmatter-bad-applies': () => '"applies" must be a list of globs, e.g. ["src/api/**"].',
    'frontmatter-bad-targets': (p) => `Invalid targets: ${p.values}. Use: ${p.allowed}.`,
    'glob-no-match': (p) => `Pattern "${p.glob}" matches no files: this rule will never apply.`,
    'missing-script': (p) => `Script "${p.script}" doesn't exist in ${p.where}. Available: ${p.available}.`,
    'missing-make-target': (p) => `Target "${p.target}" doesn't exist in ${p.where}.`,
    'wrong-package-manager': (p) => `This project uses ${p.expected} (per its lockfile), but this says ${p.used}.`,
    'missing-path': (p) => `"${p.path}" doesn't exist in the project.${p.suggestion ? ` Did you mean ${p.suggestion}?` : ''}`,
    'broken-import': (p) => `Import @${p.target} points to a file that doesn't exist.`,
    'import-not-portable': (p) => `@${p.target} only works in Claude Code (CLAUDE.md). In AGENTS.md it's plain text.`,
    'wrong-library': (p) => `Mentions ${p.mentioned}, which isn't installed. The project uses ${p.installed}.`,
    'version-mismatch': (p) => `Says ${p.library} ${p.mentioned}, but package.json has ${p.range} (v${p.actual}).`,
    duplicate: (p) => `Duplicate instruction in ${p.other}:${p.otherLine}. Keep it in one place.`,
    'out-of-sync': () => 'Generated file is out of date with the source rules. Regenerate with Concord.',
    'hand-edited': (p) => `Concord generates this file and it was edited by hand: changes will be lost on regenerate. Edit ${p.sources} instead.`,
    'handwritten-conflict': () => 'Concord wants to generate this file, but it was written by hand. Import its content into the source rules.',
    'missing-agents-import': (p) => `Claude Code ignores AGENTS.md when CLAUDE.md exists. Add "${p.ref}" so it reads the shared rules.`,
    'agents-only-visible': () => 'This rule targets AGENTS.md only, but Claude Code will read it too because CLAUDE.md imports AGENTS.md.',
    ai: (p) => String(p.message),
  },
}

const UI = {
  es: {
    fixReplace: (v: string) => `Cambiar por «${v}»`,
    fixAddImport: (v: string) => `Añadir ${v} al principio`,
    fixGenerate: 'Regenerar archivos con Concord',
    fixImport: 'Importar instrucciones existentes',
    fixIgnore: 'Ignorar en esta línea (concord-ignore)',
    fixAiApply: 'Aplicar sugerencia de la IA',
    fixAiAdd: 'Añadir el texto sugerido por la IA',
    groupSource: 'Reglas fuente',
    groupGenerated: 'Generados por Concord',
    groupHandwritten: 'Escritos a mano',
    groupOther: 'Otras herramientas (sin sincronizar)',
    applies: (g: string) => `solo ${g}`,
    onlyTargets: (t: string) => `→ ${t}`,
    personal: 'personal',
    problems: (n: number) => (n === 1 ? '1 problema' : `${n} problemas`),
    statusOk: 'Concord: todo en orden',
    statusProblems: (n: number) => `Concord: ${n === 1 ? '1 problema' : `${n} problemas`}`,
    generated: (n: number, d: number) => `Concord: ${n} archivo(s) actualizados${d ? `, ${d} eliminado(s)` : ''}.`,
    upToDate: 'Concord: los archivos generados ya están al día.',
    noRules: (dir: string) => `No hay reglas en ${dir}. Crea una o importa tus instrucciones actuales.`,
    conflicts: (list: string) => `Estos archivos se han editado a mano o no los creó Concord:\n${list}\n\n¿Sobrescribirlos?`,
    overwrite: 'Sobrescribir',
    skipConflicts: 'Solo los demás',
    importInstead: 'Importar primero',
    askImport: (file: string, ref: string) => `${file} no importa AGENTS.md, así que Claude Code no verá las reglas comunes. ¿Añadir «${ref}»?`,
    add: 'Añadir',
    notNow: 'Ahora no',
    autoConflict: 'Concord no ha regenerado porque hay archivos editados a mano.',
    review: 'Ver',
    importNothing: 'No hay instrucciones escritas a mano que importar.',
    importExisting: (dir: string) => `Ya hay reglas en ${dir}. Importa solo en un proyecto sin reglas, o mueve las actuales.`,
    importConfirm: (n: number, files: string) => `Se crearán ${n} reglas a partir de:\n${files}\n\nLos originales se moverán a .agents/backup/ y Concord generará los nuevos archivos.`,
    importButton: 'Importar',
    importDone: (n: number) => `Importadas ${n} reglas.`,
    importMerged: (t: string) => `Secciones repetidas unidas: ${t}.`,
    importSimilar: (t: string) => `Secciones con el mismo título y distinto texto (revísalas): ${t}.`,
    importSkipped: (f: string) => `No importados (formato aún no soportado): ${f}.`,
    importApproximated: (f: string) => `Reglas de Cursor que el agente elegía por su descripción o que eran manuales; ahora se aplican siempre (revísalas): ${f}.`,
    initDone: 'Regla de ejemplo creada. Edítala y guarda: Concord generará los archivos.',
    initExists: 'Ya hay instrucciones en el proyecto. ¿Quieres importarlas?',
    createRule: 'Crear regla',
    previewOpenFile: 'Abre un archivo del proyecto para ver qué reglas recibe cada agente.',
    previewCount: (n: number) => (n === 1 ? '1 regla' : `${n} reglas`),
    previewScoped: 'por ruta',
    toolName: { claude: 'Claude Code', agents: 'AGENTS.md (Codex, Gemini CLI, Zed…)', copilot: 'GitHub Copilot', cursor: 'Cursor / Grok Build' } as Record<string, string>,
    newRulePrompt: 'Nombre de la nueva regla',
    newRulePlaceholder: 'p. ej. testing, api, estilo',
    reviewing: 'Concord: revisando instrucciones con IA…',
    reviewNone: 'Concord: no hay instrucciones que revisar.',
    reviewDone: (n: number) => (n ? `Concord: la IA ha encontrado ${n} punto(s) a revisar. Míralos en Problemas.` : 'Concord: la IA no ha encontrado problemas.'),
    reviewFailed: (e: string) => `Concord: la revisión con IA ha fallado: ${e}`,
    noProvider: 'Para revisar con IA necesitas GitHub Copilot o una clave de API de Anthropic.',
    setKey: 'Configurar clave',
    keyPrompt: 'Clave de API de Anthropic (se guarda cifrada en VS Code)',
    keySaved: 'Clave guardada.',
    keyCleared: 'Clave eliminada.',
    consentDenied: 'No se ha dado permiso para usar el modelo de lenguaje.',
    aiKind: { contradiction: 'Contradicción', outdated: 'Desactualizado', missing: 'Falta', unclear: 'Ambiguo' } as Record<string, string>,
    aiRelated: (f: string) => ` (relacionado: ${f})`,
    aiSuggestion: (s: string) => `\nSugerencia: ${s}`,
    language: 'español',
    exampleRule: `---
# applies: ["src/api/**"]   # opcional: solo para estos archivos
# targets: [claude, agents] # opcional: por defecto, los de la configuración
---
# General

- Responde en español.
- Antes de terminar, ejecuta los tests.
`,
  },
  en: {
    fixReplace: (v: string) => `Change to "${v}"`,
    fixAddImport: (v: string) => `Add ${v} at the top`,
    fixGenerate: 'Regenerate files with Concord',
    fixImport: 'Import existing instructions',
    fixIgnore: 'Ignore on this line (concord-ignore)',
    fixAiApply: "Apply the AI's suggestion",
    fixAiAdd: 'Add the text suggested by the AI',
    groupSource: 'Source rules',
    groupGenerated: 'Generated by Concord',
    groupHandwritten: 'Hand-written',
    groupOther: 'Other tools (not synced)',
    applies: (g: string) => `only ${g}`,
    onlyTargets: (t: string) => `→ ${t}`,
    personal: 'personal',
    problems: (n: number) => (n === 1 ? '1 problem' : `${n} problems`),
    statusOk: 'Concord: all good',
    statusProblems: (n: number) => `Concord: ${n === 1 ? '1 problem' : `${n} problems`}`,
    generated: (n: number, d: number) => `Concord: ${n} file(s) updated${d ? `, ${d} removed` : ''}.`,
    upToDate: 'Concord: generated files are already up to date.',
    noRules: (dir: string) => `No rules in ${dir}. Create one or import your current instructions.`,
    conflicts: (list: string) => `These files were edited by hand or not created by Concord:\n${list}\n\nOverwrite them?`,
    overwrite: 'Overwrite',
    skipConflicts: 'Only the others',
    importInstead: 'Import first',
    askImport: (file: string, ref: string) => `${file} doesn't import AGENTS.md, so Claude Code won't see the shared rules. Add "${ref}"?`,
    add: 'Add',
    notNow: 'Not now',
    autoConflict: "Concord didn't regenerate because some files were edited by hand.",
    review: 'Show',
    importNothing: 'There are no hand-written instructions to import.',
    importExisting: (dir: string) => `There are already rules in ${dir}. Import only into a project without rules, or move the current ones.`,
    importConfirm: (n: number, files: string) => `${n} rules will be created from:\n${files}\n\nThe originals will be moved to .agents/backup/ and Concord will generate the new files.`,
    importButton: 'Import',
    importDone: (n: number) => `Imported ${n} rules.`,
    importMerged: (t: string) => `Repeated sections merged: ${t}.`,
    importSimilar: (t: string) => `Sections with the same title but different text (review them): ${t}.`,
    importSkipped: (f: string) => `Not imported (format not supported yet): ${f}.`,
    importApproximated: (f: string) => `Cursor rules that were agent-requested or manual are now always applied (review them): ${f}.`,
    initDone: 'Example rule created. Edit it and save: Concord will generate the files.',
    initExists: 'This project already has instructions. Import them?',
    createRule: 'Create rule',
    previewOpenFile: 'Open a project file to see which rules each agent receives.',
    previewCount: (n: number) => (n === 1 ? '1 rule' : `${n} rules`),
    previewScoped: 'by path',
    toolName: { claude: 'Claude Code', agents: 'AGENTS.md (Codex, Gemini CLI, Zed…)', copilot: 'GitHub Copilot', cursor: 'Cursor / Grok Build' } as Record<string, string>,
    newRulePrompt: 'Name of the new rule',
    newRulePlaceholder: 'e.g. testing, api, style',
    reviewing: 'Concord: reviewing instructions with AI…',
    reviewNone: 'Concord: there are no instructions to review.',
    reviewDone: (n: number) => (n ? `Concord: the AI found ${n} point(s) to review. See the Problems panel.` : 'Concord: the AI found no problems.'),
    reviewFailed: (e: string) => `Concord: AI review failed: ${e}`,
    noProvider: 'AI review needs GitHub Copilot or an Anthropic API key.',
    setKey: 'Set API key',
    keyPrompt: 'Anthropic API key (stored encrypted by VS Code)',
    keySaved: 'API key saved.',
    keyCleared: 'API key removed.',
    consentDenied: 'Permission to use the language model was not granted.',
    aiKind: { contradiction: 'Contradiction', outdated: 'Outdated', missing: 'Missing', unclear: 'Unclear' } as Record<string, string>,
    aiRelated: (f: string) => ` (related: ${f})`,
    aiSuggestion: (s: string) => `\nSuggestion: ${s}`,
    language: 'English',
    exampleRule: `---
# applies: ["src/api/**"]   # optional: only for these files
# targets: [claude, agents] # optional: defaults to the workspace setting
---
# General

- Keep answers short.
- Run the tests before finishing.
`,
  },
}

export type Strings = (typeof UI)['en']

export function strings(lang: Lang): Strings {
  return UI[lang]
}

export function diagnosticMessage(d: Diagnostic, lang: Lang): string {
  if (d.code === 'ai') {
    const s = UI[lang]
    const kind = s.aiKind[String(d.params.kind)] ?? String(d.params.kind)
    return `${kind}: ${d.params.message}${d.params.related ? s.aiRelated(String(d.params.related)) : ''}${d.params.suggestion ? s.aiSuggestion(String(d.params.suggestion)) : ''}`
  }
  return DIAG[lang][d.code](d.params)
}

export function fixTitle(fix: Fix, lang: Lang): string {
  const s = UI[lang]
  if (fix.kind === 'generate') return s.fixGenerate
  if (fix.kind === 'import') return s.fixImport
  const v = fix.params?.value ?? ''
  switch (fix.title) {
    case 'replace-with':
      return s.fixReplace(v)
    case 'add-import':
      return s.fixAddImport(v)
    case 'ai-apply':
      return s.fixAiApply
    case 'ai-add':
      return s.fixAiAdd
    default:
      return fix.title
  }
}
