import test from 'node:test'
import assert from 'node:assert/strict'
import { initTracker } from '../lib/tracker.js'
import { buildNudge, resolveNudgeLocale } from '../lib/nudges.js'
import { signalSummary } from '../lib/nudges.js'
import { createPushMessage } from '../lib/push-message.js'

const OBJECTIVE = '既然你跑通了这个项目，那就继续对照实验，看看能否让模型 benchmark 提升；你拥有修改这个项目代码的权限，核心目标是让模型表现的更好。'

test('automatic reminder locale follows the human message', () => {
  assert.equal(resolveNudgeLocale('auto', '帮我修复登录'), 'zh')
  assert.equal(resolveNudgeLocale('auto', 'Please fix the login bug'), 'en')
  assert.equal(resolveNudgeLocale('en', '帮我修复登录'), 'en')
  assert.equal(resolveNudgeLocale('zh', 'fix it'), 'zh')
})

test('Chinese act reminders state the observation and escalate on the final stage', () => {
  const tracker = { ...initTracker(), readCalls: 2 }
  const first = buildNudge({ kind: 'act', stage: 1, max: 2, tracker, locale: 'zh', signals: ['offers_to_act'] })
  assert.ok(first.text.includes('[Push 提醒 1/2]'))
  assert.ok(first.text.includes('只做了只读调查'))
  assert.ok(!first.text.includes('最后一次'))
  assert.ok(first.text.includes('先') || first.text.includes('可回退'))
  assert.ok(first.summary.includes('Push 提醒 1/2'))

  const second = buildNudge({ kind: 'act', stage: 2, max: 2, tracker: { ...tracker, actionCallsAfterNudge: 0, callsAfterNudge: 0 }, locale: 'zh', signals: ['offers_to_act'] })
  assert.ok(second.text.includes('[Push 提醒 2/2，最后一次]'))
  assert.ok(second.text.includes('没有检测到任何工具调用'))
  assert.ok(second.text.includes('具体阻碍'))
})

test('Chinese act observations distinguish no tools, reading only, testing only, and delivered work', () => {
  const base = initTracker()
  assert.ok(buildNudge({ kind: 'act', stage: 1, max: 2, tracker: base, locale: 'zh', signals: ['offers_to_act'] }).text.includes('还没有调用任何执行工具'))
  const tested = buildNudge({ kind: 'act', stage: 1, max: 2, tracker: { ...base, readCalls: 3, runCalls: 7 }, locale: 'zh', signals: ['offers_to_act'] }).text
  assert.ok(tested.includes('运行命令或测试 7 次') && tested.includes('只做了测试、调查或记录'))
  assert.ok(buildNudge({ kind: 'act', stage: 1, max: 2, tracker: { ...base, sourceWrites: 1, writeCalls: 1 }, locale: 'zh', signals: ['offers_to_act'] }).text.includes('做过一些操作'))
})

test('a stall reminder names the counts, the objective, and the streak, and says what to change', () => {
  const tracker = {
    ...initTracker(),
    readCalls: 9,
    runCalls: 21,
    writeCalls: 1,
    noteWrites: 1,
    turnIsGoal: true,
    goalRound: 8,
    goalMaxRounds: 256,
    goalObjective: OBJECTIVE,
    stalledGoalRounds: 7,
  }
  const built = buildNudge({ kind: 'act', stage: 1, max: 2, tracker, locale: 'zh', signals: ['analysis_only', 'deferred_work'] })
  const lines = built.text.split('\n')
  assert.ok(lines[0].includes('[Push 提醒 1/2]') && lines[0].includes('停在了测试、调查和分析上'))
  assert.ok(built.text.includes('读取/检索 9 次；运行命令或测试 21 次；修改文件 1 次（文档或笔记 1）'))
  assert.ok(built.text.includes('没有改动源代码、配置或任务要交付的文件'))
  assert.ok(built.text.includes(`当前目标（第 8/256 轮）：${OBJECTIVE}`))
  assert.ok(built.text.includes('已经连续 8 轮没有落地代码改动'))
  assert.ok(built.text.includes('测试和分析是中间步骤，不是交付'))
  assert.ok(built.text.includes('改项目代码、配置或规则本身，而不是只增加测试、基准或更新进度文档'))
  assert.ok(built.text.includes('把你说"下一轮再做"的事情现在就做掉'))
  assert.ok(built.text.includes('如果你已经通过命令行完成了修改'))
  assert.ok(built.text.includes('具体阻碍'))
  assert.ok(!built.text.includes('- 用户要的是结果时'), 'the hand-back bullets do not dilute a stall reminder')
  assert.ok(built.summary.includes('Push 提醒 1/2') && built.summary.includes('只测试/分析、未落地改动') && built.summary.includes('把工作推到下一轮'))

  // Without a streak there is no streak line, and a long objective is clipped to one line.
  const first = buildNudge({ kind: 'act', stage: 1, max: 2, tracker: { ...tracker, stalledGoalRounds: 0, goalObjective: OBJECTIVE.repeat(4) }, locale: 'zh', signals: ['analysis_only'] }).text
  assert.ok(!first.includes('连续'))
  assert.ok(first.split('\n').some((line) => line.startsWith('当前目标（第 8/256 轮）：') && Array.from(line).length < 180 && line.endsWith('…')))

  // The final reminder is blunt about the one thing left to do.
  const last = buildNudge({ kind: 'act', stage: 2, max: 2, tracker: { ...tracker, callsAfterNudge: 3 }, locale: 'zh', signals: ['analysis_only'] }).text
  assert.ok(last.includes('[Push 提醒 2/2，最后一次]'))
  assert.ok(last.includes('上次提醒后你又做了测试或调查，但仍然没有落地代码改动'))
  assert.ok(last.includes('用编辑工具改一处最关键、现在就能动手的代码或配置'))
  assert.equal(last.split('\n').filter((line) => line.startsWith('- ')).length, 2)
})

test('an open-problem reminder asks for the most fixable problem and reasons for the rest', () => {
  const tracker = { ...initTracker(), readCalls: 3, runCalls: 5, writeCalls: 2, sourceWrites: 2, actionCalls: 7 }
  const built = buildNudge({ kind: 'act', stage: 1, max: 2, tracker, locale: 'zh', signals: ['open_problem'] })
  assert.ok(built.text.includes('你报告了没有解决的问题，但停在了汇报上'))
  assert.ok(built.text.includes('检测到的信号：答复里明确说有问题没有修复或解决'))
  assert.ok(built.text.includes('本轮你做过一些操作（读取/检索 3 次；运行命令或测试 5 次；修改文件 2 次（源码/配置 2））'))
  assert.ok(built.text.includes('从你列出的问题里挑最关键、现在能动手的一个直接修复并验证'))
  assert.ok(built.summary.includes('报告了未解决的问题'))
})

test('stall reminders carry unfinished todos and quote the previous reply to prevent rephrasing', () => {
  const tracker = {
    ...initTracker(),
    runCalls: 4,
    writeCalls: 1,
    testWrites: 1,
    pendingTodos: [
      { status: 'in_progress', content: '给困难样本补充误报回归' },
      { status: 'pending', content: '重跑评分并记录前后对比' },
    ],
    lastAssistantText: '评测已经完成，我下一轮再继续改分类器。',
  }
  const first = buildNudge({ kind: 'act', stage: 1, max: 2, tracker, locale: 'zh', signals: ['analysis_only', 'deferred_work'] }).text
  assert.ok(first.includes('未完成待办（从中挑一项现在就能推进的立即动手）：'))
  assert.ok(first.includes('- [进行中] 给困难样本补充误报回归'))
  assert.ok(first.includes('- [待开始] 重跑评分并记录前后对比'))
  assert.ok(first.includes('你刚才的收尾原话（节选）：评测已经完成，我下一轮再继续改分类器。'))
  assert.ok(first.includes('这次不要复述它'))

  const second = buildNudge({
    kind: 'act', stage: 2, max: 2,
    tracker: { ...tracker, lastNudgedText: '评测已经完成，我下一轮再继续改分类器。', lastAssistantText: '还没解决，下一轮我继续。' },
    locale: 'zh', signals: ['analysis_only', 'deferred_work'],
  }).text
  assert.ok(second.includes('你上次被提醒前的收尾原话（节选）：评测已经完成，我下一轮再继续改分类器。'))
  assert.ok(second.includes('这一次你仍然只说：还没解决，下一轮我继续。'))
  assert.ok(second.includes('不要只换一种说法'))

  const english = buildNudge({
    kind: 'act', stage: 1, max: 2,
    tracker: { ...tracker, lastAssistantText: 'Baseline is done; I will fix the classifier later.' },
    locale: 'en', signals: ['analysis_only'],
  }).text
  assert.ok(english.includes('Unfinished todo list'))
  assert.ok(english.includes('Your closing words just now (excerpt): Baseline is done'))
})

test('outside a goal loop the objective and streak are not mentioned', () => {
  const built = buildNudge({ kind: 'act', stage: 1, max: 2, tracker: { ...initTracker(), stalledGoalRounds: 3, goalObjective: OBJECTIVE, runCalls: 2 }, locale: 'zh', signals: ['analysis_only'] })
  assert.ok(!built.text.includes('当前目标'))
  assert.ok(!built.text.includes('连续'))
  assert.ok(built.text.includes('运行命令或测试 2 次'))
})

test('Chinese review reminder covers verification, plain explanation, rollback, and lessons', () => {
  const built = buildNudge({ kind: 'review', stage: 1, max: 2, tracker: initTracker(), locale: 'zh' })
  assert.ok(built.text.includes('[Push 终检]'))
  assert.ok(built.text.includes('验证'))
  assert.ok(built.text.includes('回退'))
  assert.ok(built.text.includes('AGENTS.md'))
  assert.ok(built.summary.includes('终检'))
})

test('English reminders mirror the kinds and the stall wording', () => {
  const tracker = { ...initTracker(), readCalls: 1 }
  const act = buildNudge({ kind: 'act', stage: 1, max: 2, tracker, locale: 'en', signals: ['offers_to_act'] })
  assert.ok(act.text.includes('[Push check 1/2]'))
  assert.ok(act.text.includes('only read or inspected'))
  assert.ok(act.summary.includes('Push reminder 1/2'))

  const last = buildNudge({ kind: 'act', stage: 2, max: 2, tracker: { ...tracker, actionCallsAfterNudge: 0, callsAfterNudge: 0 }, locale: 'en', signals: ['offers_to_act'] })
  assert.ok(last.text.includes('final reminder'))
  assert.ok(last.text.includes('No tool calls have been detected since the last reminder'))

  const review = buildNudge({ kind: 'review', stage: 1, max: 2, tracker, locale: 'en' })
  assert.ok(review.text.includes('[Push final check]'))
  assert.ok(review.text.includes('AGENTS.md'))
  assert.ok(review.summary.includes('final check'))

  const stall = buildNudge({
    kind: 'act',
    stage: 1,
    max: 2,
    tracker: { ...initTracker(), readCalls: 9, runCalls: 21, writeCalls: 14, testWrites: 13, noteWrites: 1, turnIsGoal: true, goalRound: 1, goalMaxRounds: 256, goalObjective: OBJECTIVE, stalledGoalRounds: 2 },
    locale: 'en',
    signals: ['analysis_only', 'deferred_work'],
  })
  assert.ok(stall.text.includes('[Push check 1/2] This turn stopped at testing, investigating, and analysing'))
  assert.ok(stall.text.includes('9 read/search calls; 21 command or test runs; 14 file edits (13 test/benchmark, 1 doc/note)'))
  assert.ok(stall.text.includes('Current objective (round 1/256):'))
  assert.ok(stall.text.includes('3 rounds in a row have delivered no code change'))
  assert.ok(stall.text.includes('Turn what you found into an actual fix'))
  assert.ok(stall.text.includes('Do now what you said you would do "next round"'))
  assert.ok(stall.summary.includes('testing/analysis only, nothing delivered'))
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
