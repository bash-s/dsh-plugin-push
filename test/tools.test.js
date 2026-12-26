import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyTool, classifyWrite, classifyWriteTarget, isDelegationTool, isReadOnlyTool, isShellTool, isWriteTool, parseToolArguments, toolEffect, writeTargets } from '../lib/tools.js'

test('investigation and bookkeeping tools are read-only', () => {
  for (const name of [
    'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'cordis_inspect', 'skill',
    'job_list', 'job_output', 'schedule_list', 'schedule_view', 'todo_write', 'record_task_intent',
    'ask_user_question', 'load_workspace_dependencies', 'list_tools', 'get_status', 'workspace_status',
    'wait_agent', 'present', 'get_goal', 'list_subagent_models', 'harness2_status',
  ]) {
    assert.equal(isReadOnlyTool(name), true, name)
    assert.equal(classifyTool(name), 'read', name)
    assert.equal(toolEffect(name).kind, 'read', name)
  }
})

test('mutating, executing, and state-changing tools are actions', () => {
  for (const name of ['write', 'edit', 'apply_patch', 'pwsh', 'bash', 'run_code', 'create_goal', 'update_goal', 'schedule_create', 'job_kill', 'cua_run_code', 'subagent', 'workflow']) {
    assert.equal(isReadOnlyTool(name), false, name)
    assert.equal(classifyTool(name), 'action', name)
  }
})

test('shell commands are runs, never writes, whatever the command does', () => {
  for (const name of ['pwsh', 'bash', 'powershell', 'cua_run_code']) {
    assert.equal(isShellTool(name), true, name)
    assert.equal(isWriteTool(name), false, name)
  }
  // Logging, fixture data, and selection files written from a shell are scaffolding, not delivery.
  const command = JSON.stringify({ command: "New-Item -ItemType Directory $d; python bench.py baseline --out x > $d/log.txt 2>&1; Copy-Item a b; git commit -m fix" })
  assert.deepEqual(toolEffect('pwsh', command), { kind: 'run', shell: true })
  assert.deepEqual(toolEffect('bash', '{}'), { kind: 'run', shell: true })
  assert.deepEqual(toolEffect('some_future_tool'), { kind: 'run', shell: false })
  assert.equal(classifyTool(''), 'action')
  assert.equal(classifyTool(undefined), 'action')
})

test('file-editing tools are writes', () => {
  for (const name of ['write', 'edit', 'multi_edit', 'apply_patch', 'notebook_edit', 'write_file', 'str_replace_based_edit_tool']) {
    assert.equal(isWriteTool(name), true, name)
    assert.equal(toolEffect(name).kind, 'write', name)
  }
})

test('multi-command tools depend on their command argument', () => {
  assert.equal(toolEffect('str_replace_editor', JSON.stringify({ command: 'view', path: 'a.py' })).kind, 'read')
  for (const command of ['create', 'str_replace', 'insert', 'undo_edit']) {
    assert.equal(toolEffect('str_replace_editor', JSON.stringify({ command, path: 'a.py' })).kind, 'write', command)
  }
  assert.equal(toolEffect('plugin_manager', JSON.stringify({ action: 'list' })).kind, 'read')
  assert.equal(toolEffect('plugin_manager', JSON.stringify({ action: 'install', target: 'x' })).kind, 'run')
  assert.equal(toolEffect('plugin_manager').kind, 'run')
})

test('delegating tools are their own class', () => {
  for (const name of ['subagent', 'subagent_fork', 'workflow', 'spawn_agent']) {
    assert.equal(isDelegationTool(name), true, name)
    assert.equal(toolEffect(name).kind, 'delegate', name)
  }
  assert.equal(isDelegationTool('list_agents'), false)
})

test('arguments are read from the logged JSON string, an object, or nothing', () => {
  assert.deepEqual(parseToolArguments('{"file_path":"a.ts"}'), { file_path: 'a.ts' })
  assert.deepEqual(parseToolArguments({ file_path: 'a.ts' }), { file_path: 'a.ts' })
  assert.deepEqual(parseToolArguments('{not json'), {})
  assert.deepEqual(parseToolArguments('[1,2]'), {})
  assert.deepEqual(parseToolArguments(null), {})
  assert.deepEqual(parseToolArguments(undefined), {})
})

test('write targets come from a path argument or from apply_patch headers', () => {
  assert.deepEqual(writeTargets('write', { file_path: 'src/a.py' }), ['src/a.py'])
  assert.deepEqual(writeTargets('str_replace_editor', { path: 'b.ts', command: 'create' }), ['b.ts'])
  const patch = '*** Begin Patch\n*** Add File: src/new.py\n+x\n*** Update File: docs/notes/progress.md\n@@\n-a\n+b\n*** End Patch'
  assert.deepEqual(writeTargets('apply_patch', { input: patch }), ['src/new.py', 'docs/notes/progress.md'])
  assert.deepEqual(writeTargets('write', {}), [])
})

test('written paths are classified as source, test, or note', () => {
  const source = [
    'src/auth.ts', 'lib/index.js', 'harness2_dsh/adapter.py', 'package.json',
    'C:\\Users\\me\\profile\\cordis.patch.yml', 'src/config.json', '', undefined,
  ]
  for (const path of source) assert.equal(classifyWriteTarget(path), 'source', String(path))

  const test = [
    'tests/auth.test.ts', 'src/__tests__/a.spec.js', 'test_grader.py', 'grader.py', 'grader_v1.py', 'conftest.py',
    'bench.py', 'benchmarks/run.py', 'harness2-bench/tasks/csv/task.md', 'harness2-bench/bench.py',
    'evals/task.json', 'fixtures/input.csv', 'src/eval_score.py', 'app-eval/data.txt',
  ]
  for (const path of test) assert.equal(classifyWriteTarget(path), 'test', String(path))

  const note = [
    'docs/harness2-goal-progress.md', 'notes/day1.md', 'docs/usage.md', 'PROGRESS.md', 'CHANGELOG.md',
    'harness2-goal-progress.md', '.push-backups/src/a.py', 'backup/a.py', 'reports/findings.md',
    // Documentation, instructions, logs, and generated data are not the code change.
    'README.md', 'AGENTS.md', '.agents/skills/format-check/SKILL.md', 'harnesses/strict/AGENTS.md',
    'docs/config.json', 'reports/metrics.json', 'results.json', 'run.log', 'output.xml',
    'tmp/scratch.py', '.cache/index.json', 'dist/app.js', 'docs/report.md',
  ]
  for (const path of note) assert.equal(classifyWriteTarget(path), 'note', String(path))
})

test('a code file is never a note, and a multi-target write counts its most substantial target', () => {
  assert.equal(classifyWriteTarget('src/progress.ts'), 'source')
  assert.equal(classifyWriteTarget('src/config.json'), 'source')
  assert.equal(classifyWriteTarget('src/log.py'), 'source')
  const both = '*** Begin Patch\n*** Update File: docs/progress.md\n*** Update File: src/a.py\n*** End Patch'
  assert.equal(classifyWrite('apply_patch', { input: both }), 'source')
  const notes = '*** Begin Patch\n*** Update File: docs/progress.md\n*** Add File: tests/a.py\n*** End Patch'
  assert.equal(classifyWrite('apply_patch', { input: notes }), 'test')
  assert.equal(classifyWrite('write', { file_path: 'docs/a.md' }), 'note')
  assert.equal(classifyWrite('write', {}), 'source')
})
