import test from 'node:test'
import assert from 'node:assert/strict'
import { PUSH_SOURCE_KIND, applyEvent, applyEvents, extractText, finishKindOf, initTracker } from '../lib/tracker.js'

const userMessage = (text, kind = 'user') => ({
  type: 'user/message',
  data: { id: `u-${text.slice(0, 8)}`, role: 'user', content: [{ type: 'text', text }], source: { kind } },
})
const assistantEvent = (content) => ({
  type: 'assistant/message',
  data: { turn: 1, step: 1, message: { id: 'a', role: 'assistant', content, source: { kind: 'model' } } },
})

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

test('a full turn folds human input, tool activity, and the final reply', () => {
  let s = initTracker()
  s = applyEvents(s, [
    { type: 'turn/start', data: { turn: 3 } },
    { type: 'user/message', data: { id: 'c', role: 'user', content: [{ type: 'text', text: 'runtime context' }], source: { kind: 'runtime-context' } } },
    userMessage('帮我修复登录 bug'),
    { type: 'step/start', data: { turn: 3, step: 1 } },
    assistantEvent([{ type: 'text', text: '我先看一下。' }, { type: 'tool-call', id: 't1', name: 'read', arguments: '{}' }]),
    { type: 'tool/call', data: { turn: 3, step: 1, callId: 't1', name: 'read', arguments: '{}' } },
    { type: 'tool/result', data: { turn: 3, step: 1, message: { role: 'tool', content: [] } } },
    { type: 'tool/call', data: { turn: 3, step: 1, callId: 't2', name: 'grep', arguments: '{}' } },
    { type: 'tool/call', data: { turn: 3, step: 1, callId: 't3', name: 'pwsh', arguments: '{}' } },
    { type: 'step/end', data: { turn: 3, step: 1 } },
  ])
  assert.equal(s.turn, 3)
  assert.equal(s.humanInTurn, true)
  assert.equal(s.humanText, '帮我修复登录 bug')
  assert.equal(s.readCalls, 2)
  assert.equal(s.actionCalls, 1)
  assert.equal(s.actionCallsAfterNudge, 1)
  assert.equal(s.lastAssistantHasToolCalls, true)
  assert.equal(s.lastAssistantText, '我先看一下。')
  assert.equal(s.nudgesThisTurn, 0)
})

test('push messages count as nudges, reset progress-since-nudge, and clear stale reply text', () => {
  let s = initTracker()
  s = applyEvents(s, [
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('改一下这个文件'),
    { type: 'tool/call', data: { name: 'edit' } },
    assistantEvent([{ type: 'text', text: '你可以自己改。' }]),
  ])
  assert.equal(s.actionCallsAfterNudge, 1)
  s = applyEvent(s, userMessage('[Push 提醒]', PUSH_SOURCE_KIND))
  assert.equal(s.nudgesThisTurn, 1)
  assert.equal(s.actionCallsAfterNudge, 0)
  assert.equal(s.actionCalls, 1)
  assert.equal(s.lastAssistantText, '')
  assert.equal(s.lastAssistantHasToolCalls, false)
})

test('other injected sources do not count as human input or nudges', () => {
  let s = initTracker()
  s = applyEvent(s, { type: 'turn/start', data: { turn: 1 } })
  for (const kind of ['runtime-context', 'time-context', 'goal', 'schedule', 'subagent']) {
    const next = applyEvent(s, userMessage('injected', kind))
    assert.equal(next, s)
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
    { type: 'tool/call', data: { name: 'read' } },
    userMessage('[Push 提醒]', PUSH_SOURCE_KIND),
    { type: 'tool/call', data: { name: 'edit' } },
    userMessage('换个任务：帮我写个脚本'),
  ])
  assert.equal(s.humanText, '换个任务：帮我写个脚本')
  assert.equal(s.nudgesThisTurn, 0)
  assert.equal(s.actionCalls, 0)
  assert.equal(s.readCalls, 0)
  assert.equal(s.actionCallsAfterNudge, 0)
  assert.equal(s.lastAssistantText, '')
})

test('a new turn resets per-turn counters but keeps plan mode', () => {
  let s = initTracker()
  s = applyEvents(s, [
    { type: 'plan/mode', data: { active: true } },
    { type: 'turn/start', data: { turn: 1 } },
    userMessage('做这件事'),
    { type: 'tool/call', data: { name: 'edit' } },
    userMessage('[Push]', PUSH_SOURCE_KIND),
    assistantEvent([{ type: 'text', text: 'done' }]),
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ])
  assert.equal(s.planActive, true)
  s = applyEvent(s, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(s.turn, 2)
  assert.equal(s.planActive, true)
  assert.equal(s.humanInTurn, false)
  assert.equal(s.humanText, '')
  assert.equal(s.nudgesThisTurn, 0)
  assert.equal(s.actionCalls, 0)
  assert.equal(s.readCalls, 0)
  assert.equal(s.actionCallsAfterNudge, 0)
  assert.equal(s.lastAssistantText, '')
  s = applyEvent(s, { type: 'plan/mode', data: { active: false } })
  assert.equal(s.planActive, false)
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
