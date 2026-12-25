import test from 'node:test'
import assert from 'node:assert/strict'
import { decide } from '../lib/decide.js'
import { initTracker } from '../lib/tracker.js'

const config = { enabled: true, maxPerTurn: 2, act: true, reviewAfterAction: true }
const tracker = (overrides = {}) => ({
  ...initTracker(),
  turn: 4,
  humanText: '帮我修复登录 bug',
  humanInTurn: true,
  lastAssistantText: '我已经找到原因。如果你需要，我可以帮你修复 auth.ts。',
  ...overrides,
})

test('an offer to act on an actionable instruction produces an act verdict', () => {
  const verdict = decide(tracker(), 4, config)
  assert.equal(verdict.kind, 'act')
  assert.equal(verdict.stage, 1)
  assert.ok(verdict.signals.includes('offers_to_act'))
})

test('huge safeguards: plan mode, wrong turn, non-human turn, no reply, tool-call-ending step, exhausted budget', () => {
  assert.equal(decide(tracker({ planActive: true }), 4, config), null)
  assert.equal(decide(tracker(), 5, config), null)
  assert.equal(decide(tracker({ humanInTurn: false }), 4, config), null)
  assert.equal(decide(tracker({ humanText: '' }), 4, config), null)
  assert.equal(decide(tracker({ lastAssistantText: '   ' }), 4, config), null)
  assert.equal(decide(tracker({ lastAssistantHasToolCalls: true }), 4, config), null)
  assert.equal(decide(tracker({ nudgesThisTurn: 2 }), 4, config), null)
  assert.equal(decide(tracker(), 4, { ...config, enabled: false }), null)
  assert.equal(decide(tracker(), 4, { ...config, maxPerTurn: 0 }), null)
  assert.equal(decide(null, 4, config), null)
})

test('non-actionable instructions and read-only requests never trigger nudges', () => {
  for (const humanText of ['你好', '什么是闭包？', '只检查，不要修改']) {
    assert.equal(decide(tracker({ humanText }), 4, config), null, humanText)
  }
})

test('a plan-only reply from an agent that only investigated gets an act verdict', () => {
  const verdict = decide(tracker({
    readCalls: 3,
    lastAssistantText: '修复方案如下：1. 修改 auth.ts；2. 更新测试；3. 运行 npm test。',
  }), 4, config)
  assert.equal(verdict.kind, 'act')
  assert.ok(verdict.signals.includes('plan_only'))
})

test('after real work, terse/hedged/unfinished replies get a review verdict', () => {
  const terse = decide(tracker({ actionCalls: 2, lastAssistantText: '改好了，应该没问题。' }), 4, config)
  assert.equal(terse.kind, 'review')
  assert.ok(terse.signals.includes('terse'))
  assert.ok(terse.signals.includes('hedge'))

  const clean = decide(tracker({
    actionCalls: 2,
    lastAssistantText: '我修复了 auth.ts 的过期判断并运行了 npm test，12 项全部通过。改动是把 > 改成 >=；回退可执行 git checkout -- auth.ts。',
  }), 4, config)
  assert.equal(clean, null)

  const unfinished = decide(tracker({ actionCalls: 1, lastAssistantText: '我实现了登录表单，但还没实现退出登录，TODO 已标记，下一步可以继续做退出登录。' }), 4, config)
  assert.equal(unfinished.kind, 'review')
  assert.ok(unfinished.signals.includes('unfinished'))
})

test('a review is not repeated after a reminder unless the agent did more work', () => {
  const stalled = tracker({ actionCalls: 1, nudgesThisTurn: 1, actionCallsAfterNudge: 0, lastAssistantText: '改好了，应该没问题。' })
  assert.equal(decide(stalled, 4, config), null)

  const actedAgain = tracker({ actionCalls: 2, nudgesThisTurn: 1, actionCallsAfterNudge: 1, lastAssistantText: '改好了，应该没问题。' })
  const verdict = decide(actedAgain, 4, config)
  assert.equal(verdict.kind, 'review')
  assert.equal(verdict.stage, 2)
})

test('an act reminder can escalate to stage 2 and then stops at maxPerTurn', () => {
  const offer = '如果你需要，我可以帮你继续处理剩下的部分。'
  const first = decide(tracker({ nudgesThisTurn: 0, lastAssistantText: offer }), 4, config)
  assert.equal(first.stage, 1)
  const second = decide(tracker({ nudgesThisTurn: 1, lastAssistantText: offer }), 4, config)
  assert.equal(second.stage, 2)
  assert.equal(decide(tracker({ nudgesThisTurn: 2, lastAssistantText: offer }), 4, config), null)
  const oneOnly = decide(tracker({ nudgesThisTurn: 1, lastAssistantText: offer }), 4, { ...config, maxPerTurn: 1 })
  assert.equal(oneOnly, null)
})

test('feature switches can disable act or review independently', () => {
  const offer = tracker()
  assert.equal(decide(offer, 4, { ...config, act: false }), null)
  const risky = tracker({ actionCalls: 1, lastAssistantText: '改好了，应该没问题。' })
  assert.equal(decide(risky, 4, { ...config, reviewAfterAction: false }), null)
  assert.equal(decide(offer, 4, { ...config, enabled: false }), null)
})

test('deferral signals win over a review risk when both are present', () => {
  const verdict = decide(tracker({
    actionCalls: 1,
    lastAssistantText: '我已经改了一部分，应该没问题。如果你需要，我可以继续把剩下的改完。',
  }), 4, config)
  assert.equal(verdict.kind, 'act')
})

test('max-tokens truncation is never pushed on', () => {
  assert.equal(decide(tracker({ lastFinishKind: 'max-tokens' }), 4, config), null)
  assert.equal(decide(tracker({ actionCalls: 1, lastAssistantText: '改好了，应该没问题。', lastFinishKind: 'max-tokens' }), 4, config), null)
  const normal = decide(tracker({ lastFinishKind: 'stop' }), 4, config)
  assert.equal(normal.kind, 'act')
})

test('completed work with an optional offer is not pushed, while a hedge still gets review', () => {
  const optional = '我修复了 auth.ts 并运行了测试，12 项全部通过。改动是把 > 改成 >=。如果你需要，我可以帮你运行一组回归测试。'
  assert.equal(decide(tracker({ actionCalls: 2, lastAssistantText: optional }), 4, config), null)
  const hedged = '已修复并测试通过。应该没问题。如果你需要，我可以帮你运行回归测试。'
  const verdict = decide(tracker({ actionCalls: 2, lastAssistantText: hedged }), 4, config)
  assert.equal(verdict.kind, 'review')
  assert.ok(verdict.signals.includes('hedge'))
})

test('completed work with a promise to verify still gets an action reminder', () => {
  const zh = decide(tracker({ actionCalls: 1, lastAssistantText: '我已经修复了 auth.ts 中的过期判断问题，并说明了回退方法。我会马上运行回归测试并把结果告诉你。' }), 4, config)
  assert.equal(zh.kind, 'act')
  assert.ok(zh.signals.includes('promise_without_action'))
  const en = decide(tracker({ actionCalls: 1, lastAssistantText: 'I have fixed the auth.ts bug and explained how to roll back it. I will run the test suite now and report the results.' }), 4, config)
  assert.equal(en.kind, 'act')
  assert.ok(en.signals.includes('promise_without_action'))
})
