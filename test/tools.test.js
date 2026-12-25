import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyTool, isReadOnlyTool } from '../lib/tools.js'

test('investigation and bookkeeping tools are read-only', () => {
  for (const name of [
    'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'cordis_inspect', 'skill',
    'job_list', 'job_output', 'schedule_list', 'schedule_view', 'todo_write', 'record_task_intent',
    'ask_user_question', 'load_workspace_dependencies', 'list_tools', 'get_status', 'workspace_status',
  ]) {
    assert.equal(isReadOnlyTool(name), true, name)
    assert.equal(classifyTool(name), 'read', name)
  }
})

test('mutating, executing, and delivery tools are actions', () => {
  for (const name of ['write', 'edit', 'apply_patch', 'pwsh', 'bash', 'run_code', 'present', 'create_goal', 'update_goal', 'schedule_create', 'job_kill', 'cua_run_code', 'subagent', 'workflow']) {
    assert.equal(isReadOnlyTool(name), false, name)
    assert.equal(classifyTool(name), 'action', name)
  }
})

test('unknown or malformed names count as actions', () => {
  assert.equal(classifyTool('some_future_tool'), 'action')
  assert.equal(classifyTool(''), 'action')
  assert.equal(classifyTool(undefined), 'action')
})
