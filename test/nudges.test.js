import test from 'node:test'
import assert from 'node:assert/strict'
import { initTracker } from '../lib/tracker.js'
import { buildNudge, resolveNudgeLocale } from '../lib/nudges.js'
import { signalSummary } from '../lib/nudges.js'
import { createPushMessage } from '../lib/push-message.js'

test('automatic reminder locale follows the human message', () => {
  assert.equal(resolveNudgeLocale('auto', '帮我修复登录'), 'zh')
  assert.equal(resolveNudgeLocale('auto', 'Please fix the login bug'), 'en')
  assert.equal(resolveNudgeLocale('en', '帮我修复登录'), 'en')
  assert.equal(resolveNudgeLocale('zh', 'fix it'), 'zh')
})

test('Chinese act reminders state the observation and escalate on the final stage', () => {
  const tracker = { ...initTracker(), readCalls: 2 }
  const first = buildNudge({ kind: 'act', stage: 1, max: 2, tracker, locale: 'zh' })
  assert.ok(first.text.includes('[Push 提醒 1/2]'))
  assert.ok(first.text.includes('只做了只读调查'))
  assert.ok(!first.text.includes('最后一次'))
  assert.ok(first.text.includes('先') || first.text.includes('可回退'))
  assert.ok(first.summary.includes('Push 提醒 1/2'))

  const second = buildNudge({ kind: 'act', stage: 2, max: 2, tracker: { ...tracker, actionCallsAfterNudge: 0 }, locale: 'zh' })
  assert.ok(second.text.includes('[Push 提醒 2/2，最后一次]'))
  assert.ok(second.text.includes('没有检测到执行类工具调用'))
  assert.ok(second.text.includes('具体阻碍'))
})

test('Chinese act observations distinguish no tools, read-only tools, and partial work', () => {
  const base = initTracker()
  assert.ok(buildNudge({ kind: 'act', stage: 1, max: 2, tracker: base, locale: 'zh' }).text.includes('还没有调用任何执行工具'))
  assert.ok(buildNudge({ kind: 'act', stage: 1, max: 2, tracker: { ...base, actionCalls: 1 }, locale: 'zh' }).text.includes('做过一些操作'))
})

test('Chinese review reminder covers verification, plain explanation, rollback, and lessons', () => {
  const built = buildNudge({ kind: 'review', stage: 1, max: 2, tracker: initTracker(), locale: 'zh' })
  assert.ok(built.text.includes('[Push 终检]'))
  assert.ok(built.text.includes('验证'))
  assert.ok(built.text.includes('回退'))
  assert.ok(built.text.includes('AGENTS.md'))
  assert.ok(built.summary.includes('终检'))
})

test('English reminders mirror the three kinds', () => {
  const tracker = { ...initTracker(), readCalls: 1 }
  const act = buildNudge({ kind: 'act', stage: 1, max: 2, tracker, locale: 'en' })
  assert.ok(act.text.includes('[Push check 1/2]'))
  assert.ok(act.text.includes('only read or inspected'))
  assert.ok(act.summary.includes('Push reminder 1/2'))

  const last = buildNudge({ kind: 'act', stage: 2, max: 2, tracker, locale: 'en' })
  assert.ok(last.text.includes('final reminder'))
  assert.ok(last.text.includes('No action-type tool calls'))

  const review = buildNudge({ kind: 'review', stage: 1, max: 2, tracker, locale: 'en' })
  assert.ok(review.text.includes('[Push final check]'))
  assert.ok(review.text.includes('AGENTS.md'))
  assert.ok(review.summary.includes('final check'))
})

test('push messages are frozen notice-form user messages with a bounded summary', () => {
  const summary = '很长的摘要'.repeat(40)
  const message = createPushMessage('reminder body', { summary, kind: 'act', stage: 1 })
  assert.equal(message.role, 'user')
  assert.match(message.id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(message.content, [{ type: 'text', text: 'reminder body' }])
  assert.equal(message.source.kind, 'push')
  assert.equal(message.source.form, 'notice')
  assert.equal(message.source.nudge, 'act')
  assert.equal(message.source.stage, 1)
  assert.ok(Array.from(message.source.summary).length <= 120)
  assert.ok(message.source.summary.endsWith('…'))
  assert.equal(Object.isFrozen(message), true)
  assert.equal(Object.isFrozen(message.content), true)
  assert.equal(Object.isFrozen(message.source), true)

  const plain = createPushMessage('body')
  assert.equal(plain.source.kind, 'push')
  assert.equal(plain.source.form, 'notice')
  assert.equal(plain.source.nudge, undefined)
})

test('reminders and notice summaries name the concrete trigger signals', () => {
  const tracker = { ...initTracker(), readCalls: 1 }
  const act = buildNudge({ kind: 'act', stage: 1, max: 2, tracker, locale: 'zh', signals: ['offers_to_act', 'plan_only'] })
  assert.ok(act.text.includes('检测到的信号：') && act.text.includes('只给出了方案或步骤') && act.text.includes('停在征求同意'))
  assert.ok(act.summary.includes('Push 提醒 1/2：') && act.summary.includes('只给方案'))

  const review = buildNudge({ kind: 'review', stage: 1, max: 2, tracker, locale: 'zh', signals: ['unfinished', 'hedge', 'terse'] })
  assert.ok(review.text.includes('答复里还有未完成的部分') && review.text.includes('结论含糊或没有经过实际验证') && review.text.includes('答复过短'))
  assert.ok(review.text.startsWith('[Push 终检]'))
  assert.ok(review.summary.includes('还有未完成部分') && review.summary.includes('结论含糊/未验证'))

  const en = buildNudge({ kind: 'act', stage: 2, max: 2, tracker: { ...tracker, actionCallsAfterNudge: 0 }, locale: 'en', signals: ['hands_work_to_user'] })
  assert.ok(en.text.includes('Detected signal: leaving the next steps for the user to do.'))
  assert.ok(en.summary.includes('handing steps back to the user'))

  const enReview = buildNudge({ kind: 'review', stage: 1, max: 2, tracker, locale: 'en', signals: ['hedge', 'terse'] })
  assert.ok(enReview.text.includes('Detected signals: hedged or unverified conclusions; a reply too short'))
  assert.equal(signalSummary(['terse', 'hedge'], 'zh'), '答复过短、结论含糊/未验证')
  assert.equal(signalSummary(['terse', 'hedge'], 'en'), 'reply too short, hedged or unverified')
  assert.equal(signalSummary([], 'zh'), '')
})
