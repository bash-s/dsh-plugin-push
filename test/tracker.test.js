import test from 'node:test'
import assert from 'node:assert/strict'
import { GOAL_SOURCE_KIND, HISTORY_LIMIT, PUSH_SOURCE_KIND, applyEvent, applyEvents, effectiveActivity, extractText, finishKindOf, initTracker, parseGoalRound } from '../lib/tracker.js'

const userMessage = (text, kind = 'user', extra = {}) => ({
  type: 'user/message',
  data: { id: `u-${text.slice(0, 8)}`, role: 'user', content: [{ type: 'text', text }], source: { kind, ...extra } },
})
const assistantEvent = (content) => ({
  type: 'assistant/message',
  data: { turn: 1, step: 1, message: { id: 'a', role: 'assistant', content, source: { kind: 'model' } } },
})
const toolCall = (name, args = '{}', turn = 1, step = 1) => ({
  type: 'tool/call',
  data: { turn, step, callId: `call-${name}-${Math.random()}`, name, arguments: args },
})
const turnEnd = (turn) => ({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })

const OBJECTIVE = '让模型表现的更好，你拥有修改这个项目代码的权限'
const goalRound = (round, max = 256, objective = OBJECTIVE) => userMessage(
  `<goal_round>\nObjective: ${JSON.stringify(objective)}\nRound: ${round}/${max}\n\nContinue working toward the objective in this same session. Make concrete progress and verify the result.</goal_round>`,
  GOAL_SOURCE_KIND,
  { goalId: 'goal-1', revision: 1, round },
)

test('extractText joins only text blocks and trims', () => {
  assert.equal(extractText([
    { type: 'reasoning', text: 'hidden' },
    { type: 'text', text: ' first ' },
    { type: 'tool-call', id: 'x' },
    { type: 'text', text: 'second' },
  ]), 'first \nsecond')
  assert.equal(extractText(undefined), '')
  assert.equal(extractText([{ type: 'text', text: 42 }]), '')
})

test('parseGoalRound reads the objective and round numbers, and rejects other text', () => {
  assert.deepEqual(parseGoalRound(goalRound(3, 40).data.content[0].text), { objective: OBJECTIVE, round: 3, max: 40 })
  const quoted = JSON.stringify('say "hi" \\ now')
  assert.deepEqual(parseGoalRound(`<goal_round>\nObjective: ${quoted}\nRound: 1/5\n</goal_round>`), { objective: 'say "hi" \\ now', round: 1, max: 5 })
  // An escape JSON rejects must still leave a readable objective.
  assert.equal(parseGoalRound('<goal_round>\nObjective: "say \\"hi\\" and \\ that"\nRound: 2/5\n</goal_round>').objective, 'say "hi" and \\ that')
  assert.equal(parseGoalRound('继续'), null)
  assert.equal(parseGoalRound(undefined), null)
})

test('a full turn folds human input, tool activity by kind, and the final reply', () => {
  let s = initTracker()
  s = applyEvents(s, [
    { type: 'turn/start', data: { turn: 3 } },
    { type: 'user/message', data: { id: 'c', role: 'user', content: [{ type: 'text', text: 'runtime context' }], source: { kind: 'runtime-context' } } },
    userMessage('帮我修复登录 bug'),
    { type: 'step/start', data: { turn: 3, step: 1 } },
    assistantEvent([{ type: 'text', text: '我先看一下。' }, { type: 'tool-call', id: 't1', name: 'read', arguments: '{}' }]),
    { type: 'tool/call', data: { turn: 3, step: 1, callId: 't1', name: 'read', arguments: '{}' } },
    { type: 'tool/result', data: { turn: 3, step: 1, message: { role: 'tool', content: [] } } },
    toolCall('grep'),
    toolCall('pwsh', JSON.stringify({ command: 'npm test' })),
    toolCall('todo_write'),
    toolCall('subagent'),
    toolCall('edit', JSON.stringify({ file_path: 'src/app.ts' })),
    toolCall('write', JSON.stringify({ file_path: 'docs/progress.md' })),
    toolCall('write', JSON.stringify({ file_path: 'tests/a.test.ts' })),
    { type: 'step/end', data: { turn: 3, step: 1 } },
  ])
  assert.equal(s.turn, 3)
  assert.equal(s.humanInTurn, true)
  assert.equal(s.humanText, '帮我修复登录 bug')
  assert.equal(s.instructionKind, 'user')
  assert.equal(s.readCalls, 3, 'read, grep, and todo_write')
  assert.equal(s.runCalls, 1, 'the shell command')
  assert.equal(s.delegateCalls, 1)
  assert.equal(s.writeCalls, 3)
  assert.equal(s.sourceWrites, 1)
  assert.equal(s.testWrites, 1)
  assert.equal(s.noteWrites, 1)
  assert.equal(s.actionCalls, 5, 'runs, delegations, and writes; never reads')
  assert.equal(s.actionCallsAfterNudge, 5)
  assert.equal(s.callsAfterNudge, 8, 'every tool call, reads included')
  assert.equal(s.lastAssistantHasToolCalls, true)
  assert.equal(s.lastAssistantText, '我先看一下。')
  assert.equal(s.nudgesThisTurn, 0)
})

test('running tests is not delivery: a shell-only turn has runs but no writes', () => {
  let s = applyEvents(initTracker(), [
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('修复失败的测试'),
    toolCall('pwsh', JSON.stringify({ command: 'pytest > out.log' })),
    toolCall('pwsh', JSON.stringify({ command: "Set-Content selection.json '{}'" })),
  ])
  assert.equal(s.runCalls, 2)
  assert.equal(s.writeCalls, 0)
  assert.equal(s.sourceWrites, 0)
})

test('push messages count as nudges, reset progress-since-nudge, and clear stale reply text', () => {
  let s = initTracker()
  s = applyEvents(s, [
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('改一下这个文件'),
    toolCall('edit'),
    assistantEvent([{ type: 'text', text: '你可以自己改。' }]),
  ])
  assert.equal(s.actionCallsAfterNudge, 1)
  s = applyEvent(s, userMessage('[Push 提醒]', PUSH_SOURCE_KIND))
  assert.equal(s.nudgesThisTurn, 1)
  assert.equal(s.actionCallsAfterNudge, 0)
  assert.equal(s.callsAfterNudge, 0)
  assert.equal(s.actionCalls, 1)
  assert.equal(s.writeCalls, 1)
  assert.equal(s.lastAssistantText, '')
  assert.equal(s.lastAssistantHasToolCalls, false)
})

test('other injected sources do not count as human input or nudges', () => {
  let s = initTracker()
  s = applyEvent(s, { type: 'turn/start', data: { turn: 1 } })
  for (const kind of ['runtime-context', 'time-context', 'schedule', 'subagent', 'agent-instructions', 'tool-registry']) {
    const next = applyEvent(s, userMessage('injected', kind))
    assert.equal(next, s, kind)
  }
  assert.equal(s.humanInTurn, false)
  assert.equal(s.nudgesThisTurn, 0)
})

test('subagent sessions accept the parent agent-message as their task instruction', () => {
  const delegated = userMessage('请在项目中找到登录入口并修复过期判断', 'agent-message')
  const topLevel = applyEvent(initTracker(), { type: 'turn/start', data: { turn: 1 } })
  assert.equal(applyEvent(topLevel, delegated), topLevel, 'top-level sessions ignore agent-message')

  let sub = initTracker({ subagent: true })
  sub = applyEvent(sub, { type: 'turn/start', data: { turn: 1 } })
  sub = applyEvent(sub, delegated)
  assert.equal(sub.humanInTurn, true)
  assert.equal(sub.instructionKind, 'agent-message')
  assert.equal(sub.humanText, '请在项目中找到登录入口并修复过期判断')
  sub = applyEvent(sub, userMessage('[Push]', PUSH_SOURCE_KIND))
  assert.equal(sub.nudgesThisTurn, 1)
  assert.equal(sub.humanText, '请在项目中找到登录入口并修复过期判断', 'push reminders never replace the task text')
})

test('a new human steering message resets counters for the new instruction', () => {
  let s = initTracker()
  s = applyEvents(s, [
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('先帮我看看'),
    toolCall('read'),
    userMessage('[Push 提醒]', PUSH_SOURCE_KIND),
    toolCall('edit'),
    userMessage('换个任务：帮我写个脚本'),
  ])
  assert.equal(s.humanText, '换个任务：帮我写个脚本')
  assert.equal(s.nudgesThisTurn, 0)
  assert.equal(s.actionCalls, 0)
  assert.equal(s.readCalls, 0)
  assert.equal(s.writeCalls, 0)
  assert.equal(s.actionCallsAfterNudge, 0)
  assert.equal(s.callsAfterNudge, 0)
  assert.equal(s.lastAssistantText, '')
})

test('a new turn resets per-turn counters but keeps plan mode and history', () => {
  let s = initTracker()
  s = applyEvents(s, [
    { type: 'plan/mode', data: { active: true } },
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('做这件事'),
    toolCall('edit', JSON.stringify({ file_path: 'src/a.ts' })),
    userMessage('[Push]', PUSH_SOURCE_KIND),
    assistantEvent([{ type: 'text', text: 'done' }]),
    turnEnd(1),
  ])
  assert.equal(s.planActive, true)
  assert.deepEqual(s.history, [{ turn: 1, goal: false, delivered: true }])
  s = applyEvent(s, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(s.turn, 2)
  assert.equal(s.planActive, true)
  assert.equal(s.humanInTurn, false)
  assert.equal(s.instructionKind, null)
  assert.equal(s.turnIsGoal, false)
  assert.equal(s.humanText, '')
  assert.equal(s.goalRound, 0)
  assert.equal(s.goalObjective, '')
  assert.equal(s.wrapupActive, false)
  assert.equal(s.turnSourceWrites, 0)
  assert.equal(s.nudgesThisTurn, 0)
  for (const key of ['actionCalls', 'readCalls', 'runCalls', 'writeCalls', 'sourceWrites', 'testWrites', 'noteWrites', 'delegateCalls', 'actionCallsAfterNudge', 'callsAfterNudge']) {
    assert.equal(s[key], 0, key)
  }
  assert.equal(s.lastAssistantText, '')
  assert.deepEqual(s.history, [{ turn: 1, goal: false, delivered: true }])
  s = applyEvent(s, { type: 'plan/mode', data: { active: false } })
  assert.equal(s.planActive, false)
})

test('a goal round is an instruction: it names the objective, the round, and marks the turn', () => {
  let s = applyEvents(initTracker(), [{ type: 'turn/start', data: { turn: 6 } }, goalRound(1)])
  assert.equal(s.humanInTurn, true)
  assert.equal(s.instructionKind, 'goal')
  assert.equal(s.turnIsGoal, true)
  assert.equal(s.humanText, OBJECTIVE)
  assert.equal(s.goalObjective, OBJECTIVE)
  assert.equal(s.goalRound, 1)
  assert.equal(s.goalMaxRounds, 256)
})

test('a goal message that is not a goal-round prompt still counts, with its source round', () => {
  let s = applyEvents(initTracker(), [{ type: 'turn/start', data: { turn: 1 } }, userMessage('继续推进目标', GOAL_SOURCE_KIND, { goalId: 'g', revision: 2, round: 4 })])
  assert.equal(s.humanInTurn, true)
  assert.equal(s.instructionKind, 'goal')
  assert.equal(s.humanText, '继续推进目标')
  assert.equal(s.goalObjective, '继续推进目标')
  assert.equal(s.goalRound, 4)
  assert.equal(s.goalMaxRounds, 0)
})

test('a person steering mid-round joins the goal round and keeps its context', () => {
  let s = applyEvents(initTracker(), [
    { type: 'turn/start', data: { turn: 14 } },
    goalRound(9),
    toolCall('pwsh'),
    userMessage('测试中出现的问题你要记得解决'),
  ])
  assert.equal(s.instructionKind, 'user')
  assert.equal(s.humanText, '测试中出现的问题你要记得解决')
  assert.equal(s.turnIsGoal, true, 'the turn still belongs to the goal loop')
  assert.equal(s.goalRound, 9)
  assert.equal(s.goalObjective, OBJECTIVE)
  assert.equal(s.runCalls, 0, 'progress is judged from the new instruction')
})

test('finished turns are remembered, and goal rounds without a source write build a streak', () => {
  let s = initTracker()
  const goalTurn = (turn, paths) => [
    { type: 'turn/start', data: { turn } },
    goalRound(turn),
    toolCall('pwsh', '{}', turn),
    ...paths.map((file_path, index) => toolCall('write', JSON.stringify({ file_path }), turn, index + 2)),
    assistantEvent([{ type: 'text', text: `round ${turn} report` }]),
    turnEnd(turn),
  ]
  s = applyEvents(s, goalTurn(1, ['bench.py', 'docs/progress.md']))
  s = applyEvents(s, goalTurn(2, ['docs/progress.md']))
  assert.deepEqual(s.history, [
    { turn: 1, goal: true, delivered: false },
    { turn: 2, goal: true, delivered: false },
  ])
  assert.equal(s.stalledGoalRounds, 2)

  // A round that changes source code ends the streak.
  s = applyEvents(s, goalTurn(3, ['src/a.py', 'tests/test_a.py']))
  assert.equal(s.history.at(-1).delivered, true)
  assert.equal(s.stalledGoalRounds, 0)

  // An ordinary turn is recorded but never counts toward the goal streak.
  s = applyEvents(s, [{ type: 'turn/start', data: { turn: 4 } }, userMessage('你好'), assistantEvent([{ type: 'text', text: 'hi' }]), turnEnd(4)])
  assert.deepEqual(s.history.at(-1), { turn: 4, goal: false, delivered: false })
  assert.equal(s.stalledGoalRounds, 0)
  assert.equal(s.history.length, 4)
})

test('history is bounded and a reworded or cleared goal resets the streak', () => {
  let s = initTracker()
  for (let turn = 1; turn <= HISTORY_LIMIT + 3; turn++) {
    s = applyEvents(s, [{ type: 'turn/start', data: { turn } }, goalRound(turn), assistantEvent([{ type: 'text', text: 'report' }]), turnEnd(turn)])
  }
  assert.equal(s.history.length, HISTORY_LIMIT)
  assert.equal(s.history[0].turn, 4)
  assert.equal(s.stalledGoalRounds, HISTORY_LIMIT + 3)
  s = applyEvent(s, { type: 'goal/change', data: { kind: 'goal/change', version: 1, operation: 'edit', goal: { id: 'g', objective: 'new' } } })
  assert.equal(s.stalledGoalRounds, 0)
  assert.deepEqual(s.history, [])
  s = applyEvent(s, { type: 'goal/change', data: { kind: 'goal/change', version: 1, operation: 'pause', goal: { id: 'g' } } })
  assert.equal(s, s, 'other goal changes leave the fold alone')
})

test('the goal wrap-up notice ends reminders for the rest of the turn', () => {
  let s = applyEvents(initTracker(), [
    { type: 'turn/start', data: { turn: 15 } },
    goalRound(10),
    toolCall('update_goal', JSON.stringify({ action: 'complete' })),
    userMessage('<goal_complete>\nThe goal is marked complete and this autonomous run is ending. Write the closing message to the user now.</goal_complete>', 'tool-goal', { form: 'notice' }),
  ])
  assert.equal(s.wrapupActive, true)
  assert.equal(s.humanInTurn, true, 'the wrap-up is not a new instruction')
  assert.equal(s.humanText, OBJECTIVE)
  s = applyEvent(s, { type: 'turn/start', data: { turn: 16 } })
  assert.equal(s.wrapupActive, false)
})

test('a final text-only assistant message clears the tool-call flag', () => {
  let s = applyEvent(initTracker(), assistantEvent([{ type: 'tool-call', id: 't', name: 'read', arguments: '{}' }, { type: 'text', text: 'checking' }]))
  assert.equal(s.lastAssistantHasToolCalls, true)
  s = applyEvent(s, assistantEvent([{ type: 'text', text: 'final answer' }]))
  assert.equal(s.lastAssistantText, 'final answer')
  assert.equal(s.lastAssistantHasToolCalls, false)
})

test('irrelevant events return the same reference', () => {
  const s = initTracker()
  for (const event of [
    { type: 'tool/result', data: {} },
    { type: 'step/start', data: {} },
    { type: 'assistant/attempt', data: {} },
    { type: 'compaction/start', data: {} },
    null,
    undefined,
    { type: 'tool/call', data: null },
  ]) {
    assert.equal(applyEvent(s, event), s)
  }
  assert.equal(applyEvents(s, null), s)
})

test('finishKindOf reads the terminal finish chunk from a compact assistant stream', () => {
  assert.equal(finishKindOf(undefined), null)
  assert.equal(finishKindOf([]), null)
  assert.equal(finishKindOf([{ type: 'text-chunks', time0: 1, index: 0, dt: [], texts: ['hi'] }]), null)
  assert.equal(finishKindOf([
    { type: 'text-chunks', time0: 1, index: 0, dt: [], texts: ['hi'] },
    { type: 'chunk', time: 2, chunk: { type: 'finish', reason: { kind: 'max-tokens' } } },
  ]), 'max-tokens')
  assert.equal(finishKindOf([
    { type: 'chunk', time: 2, chunk: { type: 'finish', reason: { kind: 'stop' } } },
  ]), 'stop')
  assert.equal(finishKindOf([{ type: 'chunk', time: 2, chunk: { type: 'finish', reason: {} } }]), null)
})

test('assistant messages record max-tokens and a later normal message clears it', () => {
  const maxed = {
    type: 'assistant/message',
    data: { turn: 1, step: 1, message: { id: 'a', role: 'assistant', content: [{ type: 'text', text: '改好了，应该没' }], source: { kind: 'model' } }, stream: [{ type: 'chunk', time: 2, chunk: { type: 'finish', reason: { kind: 'max-tokens' } } }] },
  }
  let s = applyEvent(initTracker(), maxed)
  assert.equal(s.lastFinishKind, 'max-tokens')
  s = applyEvent(s, { type: 'user/message', data: { id: 'p', role: 'user', content: [{ type: 'text', text: '[Push]' }], source: { kind: PUSH_SOURCE_KIND } } })
  assert.equal(s.lastFinishKind, null)
  s = applyEvent(s, { ...maxed, data: { ...maxed.data, stream: [{ type: 'chunk', time: 2, chunk: { type: 'finish', reason: { kind: 'stop' } } }] } })
  assert.equal(s.lastFinishKind, 'stop')
})

test('a shell-only source change recorded by the workspace summary counts as delivery', () => {
  const summary = {
    turn: 1,
    cwd: 'E:/project',
    files: [{ path: 'src/auth.ts', added: 4, deleted: 1 }],
    total: 1,
    added: 4,
    deleted: 1,
  }
  let s = applyEvents(initTracker(), [
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('修复登录 bug'),
    toolCall('pwsh', JSON.stringify({ command: 'python scripts/patch_auth.py' })),
    assistantEvent([{ type: 'text', text: '补丁脚本已经执行完，12 项测试通过。' }]),
    { type: 'workspace/changes', data: { turn: 1, summary } },
  ])
  assert.equal(s.writeCalls, 0, 'shell commands remain runs, not file-tool writes')
  assert.equal(s.runCalls, 1)
  assert.equal(s.workspaceFiles, 1)
  assert.equal(s.workspaceSourceFiles, 1)
  assert.equal(s.workspaceTestFiles, 0)
  assert.deepEqual(effectiveActivity(s), {
    readCalls: 0, runCalls: 1, writeCalls: 1, sourceWrites: 1, testWrites: 0, noteWrites: 0, delegateCalls: 0,
  })
  s = applyEvents(s, [{ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }])
  assert.deepEqual(s.history, [{ turn: 1, goal: false, delivered: true }])
})

test('workspace summaries seen by the real host count files, not merely changed lines', () => {
  const goalSummary = (turn, files) => ({ type: 'workspace/changes', data: { turn, summary: { turn, cwd: 'E:/p', files, total: files.length, added: 0, deleted: 0 } } })
  let s = initTracker()
  s = applyEvents(s, [
    { type: 'turn/start', data: { turn: 1 } },
    goalRound(1),
    toolCall('pwsh'),
    goalSummary(1, [
      { path: 'harness2-bench/bench.py', added: 20, deleted: 0 },
      { path: 'docs/progress.md', added: 3, deleted: 0 },
    ]),
  ])
  assert.equal(s.workspaceFiles, 2)
  assert.equal(s.workspaceTestFiles, 1)
  assert.equal(s.workspaceNoteFiles, 1)
  assert.equal(s.workspaceSourceFiles, 0)
  s = applyEvents(s, [
    assistantEvent([{ type: 'text', text: 'Round 1 只补了评测和进度。' }]),
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ])
  assert.deepEqual(s.history, [{ turn: 1, goal: true, delivered: false }])
  assert.equal(s.stalledGoalRounds, 1)

  // A later summary with the same files is not new progress after a reminder.
  s = applyEvents(s, [
    { type: 'turn/start', data: { turn: 2 } },
    goalRound(2),
    toolCall('pwsh'),
  ])
  const old = goalSummary(2, [{ path: 'docs/progress.md', added: 3, deleted: 0 }])
  s = applyEvent(s, old)
  assert.equal(effectiveActivity(s).sourceWrites, 0)
  s = applyEvent(s, userMessage('[Push 提醒]', PUSH_SOURCE_KIND))
  assert.equal(effectiveActivity(s).writeCalls, 0, 'the reminder resets progress against the cumulative snapshot')
  s = applyEvent(s, goalSummary(2, [{ path: 'docs/progress.md', added: 3, deleted: 0 }]))
  assert.equal(effectiveActivity(s).writeCalls, 0, 'unchanged cumulative files are still old work')
  s = applyEvent(s, goalSummary(2, [{ path: 'docs/progress.md', added: 8, deleted: 0 }]))
  assert.equal(effectiveActivity(s).noteWrites, 1, 'new lines in the same note are progress, though still a note')
  assert.equal(effectiveActivity(s).sourceWrites, 0)
})

test('workspace summaries without a payload leave tool-call accounting untouched', () => {
  let s = applyEvents(initTracker(), [
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('修复 bug'),
    toolCall('edit', JSON.stringify({ file_path: 'src/a.ts' })),
  ])
  const before = s
  s = applyEvent(s, { type: 'workspace/changes', data: { turn: 1 } })
  assert.deepEqual(effectiveActivity(s), effectiveActivity(before))
  assert.equal(s.workspaceSourceFiles, 0)
})

test('changes imported by git commands or archive extraction are not counted as delivery', () => {
  const commands = [
    'git checkout main',
    'git -C E:\\repo switch feature/x',
    'git pull --rebase origin main',
    'git stash pop',
    'git restore src/auth.ts',
    'Expand-Archive -Path third-party.zip -DestinationPath . -Force',
    'tar -xf vendor.tar.gz',
    'unzip third-party.zip -d vendor',
    '7z x vendor.7z -o.',
    "python -c \"import zipfile; zipfile.ZipFile('vendor.zip').extractall('.')\"",
  ]
  for (const command of commands) {
    const summary = {
      turn: 1, cwd: 'E:/project',
      files: [
        { path: 'src/auth.ts', added: 120, deleted: 80 },
        { path: 'vendor/lib.py', added: 500, deleted: 0 },
      ],
      total: 2, added: 620, deleted: 80,
    }
    let s = applyEvents(initTracker(), [
      { type: 'turn/start', data: { turn: 1 } },
      userMessage('修复登录 bug'),
      toolCall('pwsh', JSON.stringify({ command })),
      assistantEvent([{ type: 'text', text: '测试环境更新完了，已经跑过一遍现有用例，接下来只观察结果。' }]),
      { type: 'workspace/changes', data: { turn: 1, summary } },
    ])
    assert.equal(s.workspaceExternalChanges, true, command)
    assert.equal(s.workspaceSummarySeen, 1, command)
    assert.equal(s.workspaceSummaryFiles, 2, command)
    assert.equal(effectiveActivity(s).sourceWrites, 0, command)
    assert.equal(effectiveActivity(s).writeCalls, 0, command)
    assert.equal(effectiveActivity(s).runCalls, 1, command)
    s = applyEvents(s, [
      assistantEvent([{ type: 'text', text: '测试环境更新完了，已经跑过一遍现有用例，接下来只观察结果。' }]),
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ])
    assert.deepEqual(s.history, [{ turn: 1, goal: false, delivered: false }], command)
  }
})

test('ordinary test and read-only git commands keep trusting the workspace summary', () => {
  for (const command of ['node --test', 'git status --short', 'git diff --stat', 'python bench.py']) {
    let s = applyEvents(initTracker(), [
      { type: 'turn/start', data: { turn: 1 } },
      userMessage('修复登录 bug'),
      toolCall('pwsh', JSON.stringify({ command })),
      { type: 'workspace/changes', data: { turn: 1, summary: { turn: 1, cwd: 'E:/p', files: [{ path: 'src/auth.ts', added: 2, deleted: 1 }], total: 1, added: 2, deleted: 1 } } },
    ])
    assert.equal(s.workspaceExternalChanges, false, command)
    assert.equal(s.workspaceSourceFiles, 1, command)
    assert.equal(effectiveActivity(s).sourceWrites, 1, command)
  }
})

test('a shell source fix after an external import does not revive the imported summary', () => {
  const summary = (added) => ({
    type: 'workspace/changes',
    data: { turn: 1, summary: { turn: 1, cwd: 'E:/p', files: [{ path: 'src/auth.ts', added, deleted: 0 }], total: 1, added, deleted: 0 } },
  })
  let s = applyEvents(initTracker(), [
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('修复登录 bug'),
    toolCall('pwsh', JSON.stringify({ command: 'git pull' })),
    summary(200),
  ])
  assert.equal(effectiveActivity(s).sourceWrites, 0)
  s = applyEvents(s, [
    toolCall('pwsh', JSON.stringify({ command: 'python scripts/patch_auth.py' })),
    summary(204),
  ])
  assert.equal(effectiveActivity(s).sourceWrites, 0, 'the turn imported external changes, so its summary stays untrusted')
  assert.equal(s.workspaceSummaryFiles, 1)
  // A file-tool edit remains direct evidence and still counts.
  s = applyEvent(s, toolCall('edit', JSON.stringify({ file_path: 'src/auth.ts' })))
  assert.equal(effectiveActivity(s).sourceWrites, 1)
})

test('an edit followed by a shell change to the same file counts one delivered file, not two', () => {
  let s = applyEvents(initTracker(), [
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('修复登录 bug'),
    toolCall('edit', JSON.stringify({ file_path: 'src/auth.ts' })),
    toolCall('pwsh', JSON.stringify({ command: 'python scripts/format_auth.py' })),
    { type: 'workspace/changes', data: { turn: 1, summary: { turn: 1, cwd: 'E:/p', files: [{ path: 'src/auth.ts', added: 6, deleted: 2 }], total: 1, added: 6, deleted: 2 } } },
  ])
  assert.equal(s.writeCalls, 1, 'the direct edit is still the one write call')
  assert.equal(s.sourceWrites, 1)
  assert.equal(s.workspaceFiles, 1)
  assert.equal(effectiveActivity(s).writeCalls, 1)
  assert.equal(effectiveActivity(s).sourceWrites, 1)
})

test('a push reminder keeps the quoted closing words of the reply it nudges', () => {
  let s = applyEvents(initTracker(), [
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('修复登录 bug'),
    assistantEvent([{ type: 'text', text: '先这样，下一轮我再继续修复。' }]),
  ])
  s = applyEvent(s, userMessage('[Push 提醒]', PUSH_SOURCE_KIND))
  assert.equal(s.lastNudgedText, '先这样，下一轮我再继续修复。')
  assert.equal(s.lastAssistantText, '')
  s = applyEvent(s, assistantEvent([{ type: 'text', text: '还没解决，下一轮我继续处理。' }]))
  assert.equal(s.lastAssistantText, '还没解决，下一轮我继续处理。')
  assert.equal(s.lastNudgedText, '先这样，下一轮我再继续修复。', 'stage 2 can quote the original and the repeated reply')
  s = applyEvent(s, userMessage('[Push 提醒 2]', PUSH_SOURCE_KIND))
  assert.equal(s.lastNudgedText, '还没解决，下一轮我继续处理。')
})

test('subagent sessions accept dsh-supervisor coordinator relays as their new instruction', () => {
  const relay = userMessage('请先修复登录过期判断并重新测试', 'coordinator', { form: 'relay', senderSessionId: 'parent' })
  const top = applyEvents(initTracker(), [{ type: 'turn/start', data: { turn: 1 } }, relay])
  assert.equal(top.humanInTurn, false, 'top-level sessions ignore coordinator relays')

  const sub = applyEvents(initTracker({ subagent: true }), [{ type: 'turn/start', data: { turn: 1 } }, relay])
  assert.equal(sub.humanInTurn, true)
  assert.equal(sub.humanText, '请先修复登录过期判断并重新测试')
  assert.equal(sub.instructionKind, 'agent-message')
})
