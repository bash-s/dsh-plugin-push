/**
 * Tool classification for the push tracker.
 *
 * Running a test and fixing the code it exercises are different kinds of work,
 * so the decision needs more than "read-only or not". Every call falls into one
 * of four classes:
 *
 * - `read`: investigation, bookkeeping, and waiting. They gather information
 *   but change nothing.
 * - `run`: commands, tests, builds, and other state changes that are not the
 *   work product. A failing test proves something; it does not fix it.
 * - `delegate`: work handed to a subagent, whose file changes this session
 *   cannot see.
 * - `write`: tools that edit files (`write`, `edit`, `apply_patch`, …). Only
 *   these count as delivery, because the Harness prompt routes file changes
 *   through them.
 *
 * Shell commands always stay `run`, whatever they contain: while merely testing,
 * agents write logs, fixture data, and selection files through `>` and
 * `Set-Content`. Unknown tools count as `run`: unfamiliar work is still work,
 * but not proof of a delivered change.
 *
 * A written file is then classified by its path: `source` (code, configuration,
 * anything the task delivers), `test` (tests, benchmarks, evaluation harnesses,
 * fixtures), or `note` (progress logs and other documentation). For a request to
 * fix or improve something, only `source` writes are delivery.
 */

const READ_ONLY_NAMES = new Set([
  'read', 'read_file', 'read_text', 'read_image', 'view', 'glob', 'grep', 'search', 'web_search', 'web_fetch',
  'lsp', 'skill', 'cordis_inspect', 'record_task_intent', 'ask_user_question', 'todo_write', 'todo_read',
  'load_workspace_dependencies', 'wait_agent', 'present', 'list_agents', 'list_subagent_models', 'list_tools',
  'get_goal', 'harness2_status',
])

const READ_ONLY_NAME_RE = /^(job_list|job_output|schedule_list|schedule_view|list_plugins|list_bundles|read_task_intent|memory_read)$|^(list|get|show|describe|inspect|query|find|search|fetch|count|stat|view|read)_[a-z0-9_]+$/i
const READ_ONLY_SUFFIX_RE = /[_-](list|view|status|inspect|info|search|read|output)$/

/** Tools that edit files through an explicit path argument. */
const WRITE_TOOL_RE = /^(write|edit|multi_edit|apply_patch|create|notebook_edit|patch|write_file|edit_file|create_file|update_file|patch_file|write_text_file|file_write|file_edit|insert_edit|str_replace_based_edit_tool|str_replace_editor)$|^(write|edit|create|update|modify|patch|replace|insert|append)_(files?|text_file|notebook)$|^file_(write|edit|update|patch)$/i

/** Commands of multi-command editor tools that read rather than write. */
const EDITOR_READ_COMMAND_RE = /^(view|read|show|print)$/i

/** Work handed to another agent; its file changes are invisible to this session. */
const DELEGATE_TOOL_RE = /^(subagent|subagent_fork|spawn_agent|delegate|run_subagent|dispatch_agent|workflow)$/i

const SHELL_TOOL_RE = /^(pwsh|bash|sh|shell|powershell|terminal|run_command|execute_command|exec|cmd|run_terminal_cmd|cua_run_code|computer)$/i

/** Multi-purpose tools are read-only only for their listing commands. */
const VERSATILE_TOOL_RE = /^(plugin_manager|schedule|job|goal|agent|plugin|bundle|workflow|subagent|str_replace_editor)$/
const LIST_COMMAND_RE = /^(list|status|get|show|view|search|info|inspect)$/

/** Folder names for documentation and other non-deliverable bookkeeping. */
const NOTE_DIR_RE = /^(docs?|documentation|notes?|reports?|memor(?:y|ies)|journal|changelogs?|adrs?|decisions|guides?|manuals?|wiki|research|findings|reviews?|analys[ie]s|papers?|bibliography|references?)$/i
/** Scratch, cache, and generated-output folders. */
const TEMP_DIR_RE = /^(tmp|temp|scratch|logs?|\.tmp|\.temp|\.cache|coverage|\.nyc_output|\.turbo|\.next|dist|build)$/i
/** Folder names for evaluation scaffolding built around the thing under test. */
const TEST_DIR_RE = /^(tests?|testing|__tests__|specs?|__specs__|fixtures?|__fixtures__|mocks?|bench|benchmarks?|evals?|evaluation|evaluations?|regressions?|runs?|executions?|rollouts?|results?|outputs?|__snapshots__|snapshots?)$/i
/** Folder words that mark a hyphenated folder as evaluation scaffolding (`harness2-bench`, `app-evals`). */
const TEST_DIR_WORD_RE = /^(bench|benchmarks?|evals?|runs?|executions?|rollouts?)$/i
/** Prose extensions are documentation/report material, never the code change itself. */
const NOTE_EXT_RE = /\.(md|markdown|mdx|txt|rst|adoc|org|text)$/i
/** Logs, recorded data, and temporary outputs are evidence, not delivered code. */
const ARTIFACT_EXT_RE = /\.(log|jsonl|ndjson|csv|tsv|out|err|tmp|temp|bak|orig|rej|dump|trace)$/i
/** Generated result-like data files at the workspace root or under an output folder. */
const ARTIFACT_NAME_RE = /^(?:results?|outputs?|findings|metrics|report|summary|selection|diagnostics?|baseline|scores?)(?:[-_. ].*)?\.(?:json|xml|ya?ml)$/i
const BACKUP_RE = /(?:^|[-_. /\\])(?:backups?|bak|push-backups)(?:$|[-_. /\\])/i
const TEST_FILE_RE = /^(?:test_.+|.+_test|.+\.(?:test|spec)\..+|conftest\.[^.]+|.+_bench|(?:grader|bench(?:mark)?|eval(?:uate|uation)?|scor(?:e|ing))s?[-_.].+)$/

/** Commands that can bring in or replace many files without the model editing their content. */
const GIT_EXTERNAL_RE = /\bgit(?:\.exe)?\b[^\r\n;&|]{0,160}\s(?:checkout|switch|pull|stash|restore|merge|rebase|cherry-pick|reset|clean|clone|am)\b/i
const ARCHIVE_EXTERNAL_RE = /\b(?:Expand-Archive|unzip|gunzip|bunzip2|unxz|extractall|extract_archive|unpack_archive|ZipFile::ExtractToDirectory)\b|\b(?:tar|bsdtar)(?:\.exe)?\b[^\r\n;&|]{0,120}\s(?:-[a-z]*x[a-z]*|--extract)\b|\b7z(?:a)?(?:\.exe)?\b[^\r\n;&|]{0,120}\s(?:x|e)(?:\s|$)/i

/** Split an identifier into the words its separators delimit. */
function words(value) {
  return value.toLowerCase().split(/[-_. ]+/).filter(Boolean)
}

/**
 * Read a tool call's arguments, which the session log stores as a JSON string.
 *
 * @param {unknown} raw
 * @returns {object} always an object; `{}` when the arguments are missing or malformed.
 */
export function parseToolArguments(raw) {
  if (raw === null || raw === undefined) return {}
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw !== 'string') return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/** Whether a tool name is read-only / bookkeeping for push accounting. */
export function isReadOnlyTool(name, args = {}) {
  if (typeof name !== 'string') return false
  const trimmed = name.trim()
  if (trimmed.length === 0) return false
  if (READ_ONLY_NAMES.has(trimmed.toLowerCase())) return true
  if (READ_ONLY_NAME_RE.test(trimmed) || READ_ONLY_SUFFIX_RE.test(trimmed)) return true
  if (DELEGATE_TOOL_RE.test(trimmed)) return false
  // Multi-purpose tools are read-only only for their listing commands.
  if (VERSATILE_TOOL_RE.test(trimmed)) {
    const command = typeof args.action === 'string' ? args.action : typeof args.command === 'string' ? args.command : ''
    return LIST_COMMAND_RE.test(command.trim()) || EDITOR_READ_COMMAND_RE.test(command.trim())
  }
  return false
}

/** Whether a tool is a shell or desktop-automation tool whose commands this plugin does not parse. */
export function isShellTool(name) {
  return typeof name === 'string' && SHELL_TOOL_RE.test(name.trim())
}

/**
 * Whether a shell call can import or replace files from outside this turn's
 * own edits (git checkout/switch/pull/stash/restore, archive extraction, …).
 * Those files may legitimately appear in a workspace summary without being
 * delivered work, so the tracker does not treat that summary as delivery.
 */
export function isExternalWorkspaceMutation(name, rawArguments) {
  if (!isShellTool(name)) return false
  const args = parseToolArguments(rawArguments)
  const command = typeof args.command === 'string' ? args.command : typeof args.cmd === 'string' ? args.cmd : typeof args.script === 'string' ? args.script : ''
  if (command.length === 0) return false
  return GIT_EXTERNAL_RE.test(command) || ARCHIVE_EXTERNAL_RE.test(command)
}

/** Whether a tool hands work to another agent. */
export function isDelegationTool(name) {
  return typeof name === 'string' && DELEGATE_TOOL_RE.test(name.trim())
}

/** Whether a tool call edits files (multi-command editors only for their write commands). */
export function isWriteTool(name, args = {}) {
  if (typeof name !== 'string' || !WRITE_TOOL_RE.test(name.trim())) return false
  const command = typeof args.command === 'string' ? args.command.trim() : undefined
  return command === undefined || !EDITOR_READ_COMMAND_RE.test(command)
}

/** File paths a write tool call touches, in call order. */
export function writeTargets(name, args = {}) {
  const direct = args.file_path ?? args.path ?? args.notebook_path ?? args.filePath ?? args.filename
  if (typeof direct === 'string' && direct.trim().length > 0) return [direct.trim()]
  if (typeof args.input === 'string') {
    return [...args.input.matchAll(/^\*\*\* (?:Add|Update|Delete|Move) File: (.+)$/gm)]
      .map((match) => match[1].trim())
      .filter(Boolean)
  }
  return []
}

/**
 * Classify one written path.
 *
 * `test` and `note` writes support the work without being the work: a new
 * benchmark proves a bug, a progress entry records it. Anything else is
 * `source`, including unknown shapes.
 *
 * @param {string} rawPath
 * @returns {'source' | 'test' | 'note'}
 */
export function classifyWriteTarget(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) return 'source'
  const path = rawPath.trim().split('\\').join('/')
  const segments = path.split('/').filter((part) => part.length > 0 && part !== '.' && part !== '..')
  const last = segments[segments.length - 1] ?? path
  const folders = segments.slice(0, -1)

  if (BACKUP_RE.test(path.toLowerCase()) || folders.some((folder) => TEMP_DIR_RE.test(folder))) return 'note'
  if (folders.some((folder) => TEST_DIR_RE.test(folder) || words(folder).some((word) => TEST_DIR_WORD_RE.test(word)))) return 'test'
  if (TEST_FILE_RE.test(last.toLowerCase())) return 'test'
  if (NOTE_EXT_RE.test(last) || ARTIFACT_EXT_RE.test(last)) return 'note'
  if (folders.some((folder) => NOTE_DIR_RE.test(folder))) return 'note'
  if (ARTIFACT_NAME_RE.test(last) && (folders.length === 0 || folders.some((folder) => NOTE_DIR_RE.test(folder) || TEMP_DIR_RE.test(folder)))) return 'note'
  return 'source'
}

/** The delivery class of one write call with several targets: any `source` wins, then `test`, then `note`. */
export function classifyWrite(name, args = {}) {
  const classes = writeTargets(name, args).map(classifyWriteTarget)
  if (classes.includes('source')) return 'source'
  if (classes.includes('test')) return 'test'
  if (classes.includes('note')) return 'note'
  return 'source'
}

/**
 * Classify one tool call for the tracker.
 *
 * @param {string} name
 * @param {unknown} rawArguments arguments as logged (a JSON string) or already parsed.
 * @returns {{ kind: 'read' | 'run' | 'write' | 'delegate', target?: 'source' | 'test' | 'note', shell: boolean }}
 */
export function toolEffect(name, rawArguments) {
  const args = parseToolArguments(rawArguments)
  const shell = isShellTool(name)
  if (isWriteTool(name, args)) return { kind: 'write', target: classifyWrite(name, args), shell }
  if (isReadOnlyTool(name, args)) return { kind: 'read', shell }
  if (isDelegationTool(name)) return { kind: 'delegate', shell }
  return { kind: 'run', shell }
}

/** `'read'` for investigation/bookkeeping tools, `'action'` for everything else. */
export function classifyTool(name, args = {}) {
  return isReadOnlyTool(name, args) ? 'read' : 'action'
}
