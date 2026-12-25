/**
 * Coarse tool classification for the push detector.
 *
 * A tool call is either read-only investigation (`read`) or evidence that the
 * agent attempted to change or deliver something (`action`). Unknown tools
 * count as actions: it is safer to treat an unfamiliar tool as real work than
 * to claim the agent did nothing.
 */

const READ_ONLY_PATTERNS = [
  /^(read|read_image|read_file|read_text|view|glob|grep|search|web_search|web_fetch|lsp|skill|cordis_inspect|record_task_intent|ask_user_question|todo_write|load_workspace_dependencies)$/i,
  /^(job_list|job_output|schedule_list|schedule_view|list_agents|list_plugins|list_bundles|read_task_intent)$/i,
  /^(list|get|show|describe|inspect|query|find|search|fetch|count|stat|view|read)_[a-z0-9_]+$/i,
  /[_-](list|view|status|inspect|info|search|read|output)$/i,
]

/** Whether a tool name is a read-only / bookkeeping tool for push accounting. */
export function isReadOnlyTool(name) {
  if (typeof name !== 'string') return false
  const trimmed = name.trim()
  if (trimmed.length === 0) return false
  return READ_ONLY_PATTERNS.some((pattern) => pattern.test(trimmed))
}

/** `'read'` for investigation/bookkeeping tools, `'action'` for everything else. */
export function classifyTool(name) {
  return isReadOnlyTool(name) ? 'read' : 'action'
}
