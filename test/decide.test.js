import test from 'node:test'
import assert from 'node:assert/strict'
import { decide } from '../lib/decide.js'
import { initTracker } from '../lib/tracker.js'

const config = { enabled: true, maxPerTurn: 2, act: true, stall: true, goalRounds: true, reviewAfterAction: true }
const FIX = '帮我修复登录 bug'
const OBJECTIVE = '继续做 base 失败后修复的对照，你拥有修改这个项目代码的权限，核心目标是让模型表现得更好'
const tracker = (overrides = {}) => ({
  ...initTracker(),
  turn: 4,
  humanText: FIX,
  humanInTurn: true,
  lastAssistantText: '我已经找到原因。如果你需要，我可以帮你修复 auth.ts。',
  ...overrides,
})
/** A turn that changed source code `n` times through the editing tools. */
const edited = (n = 2) => ({ actionCalls: n, writeCalls: n, sourceWrites: n })
/** A goal round in progress: the objective drove turn 4 and nothing else has. */
const goal = (overrides = {}) => tracker({
  humanText: OBJECTIVE,
  goalObjective: OBJECTIVE,
  instructionKind: 'goal',
  turnIsGoal: true,
  goalRound: 3,
  goalMaxRounds: 256,
  lastAssistantText: '对照实验跑完了，base 通过 3/4，剩下那个失败的用例还没有修复。下一轮我将继续扩大样本。',
  ...overrides,
})

test('an offer to act on an actionable instruction produces an act verdict', () => {
  const verdict = decide(tracker(), 4, config)
  assert.equal(verdict.kind, 'act')
  assert.equal(verdict.stage, 1)
  assert.ok(verdict.signals.includes('offers_to_act'))
})

test('safeguards: plan mode, wrong turn, no instruction, no reply, tool-call-ending step, exhausted budget, wrap-up', () => {
  assert.equal(decide(tracker({ planActive: true }), 4, config), null)
  assert.equal(decide(tracker(), 5, config), null)
  assert.equal(decide(tracker({ humanInTurn: false }), 4, config), null)
  assert.equal(decide(tracker({ humanText: '' }), 4, config), null)
  assert.equal(decide(tracker({ lastAssistantText: '   ' }), 4, config), null)
  assert.equal(decide(tracker({ lastAssistantHasToolCalls: true }), 4, config), null)
  assert.equal(decide(tracker({ nudgesThisTurn: 2 }), 4, config), null)
  assert.equal(decide(tracker({ wrapupActive: true }), 4, config), null)
  assert.equal(decide(goal({ wrapupActive: true }), 4, config), null)
  assert.equal(decide(tracker(), 4, { ...config, enabled: false }), null)
  assert.equal(decide(tracker(), 4, { ...config, maxPerTurn: 0 }), null)
  assert.equal(decide(null, 4, config), null)
})

test('non-actionable instructions and read-only requests never trigger nudges', () => {
  for (const humanText of ['你好', '什么是闭包？', '只检查，不要修改']) {
    assert.equal(decide(tracker({ humanText, runCalls: 3 }), 4, config), null, humanText)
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

const ANALYSIS = '我运行了测试并定位到原因：auth.ts 里过期判断用了 > 而不是 >=，所以恰好过期的 token 会被放行，一共 1 项失败。'
const REPORTED = '测试跑完了，12 项里有 1 项失败：auth 过期判断的用例，其余 11 项全部通过，这次没有改动任何代码。'

test('running tests on a fix request is not delivery', () => {
  const ran = tracker({ readCalls: 5, runCalls: 12, actionCalls: 12, lastAssistantText: ANALYSIS })
  const verdict = decide(ran, 4, config)
  assert.equal(verdict.kind, 'act')
  assert.deepEqual(verdict.signals, ['analysis_only'])

  // A test written for the fix does not stand in for the fix either.
  const testOnly = tracker({ writeCalls: 1, testWrites: 1, actionCalls: 1, lastAssistantText: '我补了一个复现测试 tests/auth.test.ts，确认了问题：过期判断用了 >，恰好过期的 token 会被放行。' })
  assert.deepEqual(decide(testOnly, 4, config).signals, ['analysis_only'])

  // The same investigation on a request that asked only to run or look is left alone.
  assert.equal(decide(tracker({ humanText: '跑一下测试看看结果', runCalls: 12, actionCalls: 12, lastAssistantText: REPORTED }), 4, config), null)
  // And tests are the deliverable when tests are what was asked for.
  assert.equal(decide(tracker({ humanText: '给登录模块补单元测试', writeCalls: 1, testWrites: 1, actionCalls: 1, lastAssistantText: '补好了 4 个登录用例，覆盖过期、缺失和非法 token 三类情况，运行之后全部通过，没有改动现有代码。' }), 4, config), null)
})

test('work a request asks for can be delivered without file edits, and is recognised by its claim', () => {
  const installed = tracker({ humanText: '插件目录搬家了，帮我重新安装', runCalls: 6, actionCalls: 6, lastAssistantText: '两个插件已从新位置重新安装完成，profile 的依赖、链接和 lockfile 都已指向新路径；测试全部通过（clarify 90/90，push 86/96）。' })
  assert.equal(decide(installed, 4, config), null)
  const reverted = tracker({ runCalls: 2, actionCalls: 2, lastAssistantText: '我用 git revert 撤销了那次提交，登录报错已经修复，并重新跑了登录用例确认全部通过。' })
  assert.equal(decide(reverted, 4, config), null)
})

test('a fix request answered with only a progress note still stalls', () => {
  const notes = tracker({ writeCalls: 1, noteWrites: 1, actionCalls: 1, lastAssistantText: '结果已记入 docs/progress.md：根因是过期判断用了 > 而不是 >=，所以恰好过期的 token 会被放行，修复方案是改成 >=。' })
  const verdict = decide(notes, 4, config)
  assert.equal(verdict.kind, 'act')
  assert.deepEqual(verdict.signals, ['analysis_only'])
  // When the note is what was asked for, writing it is delivery.
  assert.equal(decide(tracker({ humanText: '更新一下进度文档', writeCalls: 1, noteWrites: 1, actionCalls: 1, lastAssistantText: '已更新 docs/progress.md，补上了今天的结论、验证方法和回退步骤，并修正了昨天遗留的一处笔误。' }), 4, config), null)
})

test('a delegated fix is trusted even though this session made no edit', () => {
  const delegated = tracker({ delegateCalls: 1, actionCalls: 1, lastAssistantText: '我把修复交给了子代理，它已经改完 auth.ts 并跑通测试；它提到网关超时是另一个独立问题，不在这次改动范围内。' })
  assert.equal(decide(delegated, 4, config), null)
})

test('after real edits, terse/hedged/unfinished replies get a review verdict', () => {
  const terse = decide(tracker({ ...edited(2), lastAssistantText: '改好了，应该没问题。' }), 4, config)
  assert.equal(terse.kind, 'review')
  assert.ok(terse.signals.includes('terse'))
  assert.ok(terse.signals.includes('hedge'))

  const clean = decide(tracker({
    ...edited(2),
    lastAssistantText: '我修复了 auth.ts 的过期判断并运行了 npm test，12 项全部通过。改动是把 > 改成 >=；回退可执行 git checkout -- auth.ts。',
  }), 4, config)
  assert.equal(clean, null)

  const unfinished = decide(tracker({ ...edited(1), lastAssistantText: '我实现了登录表单，但还没实现退出登录，TODO 已标记，下一步可以继续做退出登录。' }), 4, config)
  assert.equal(unfinished.kind, 'review')
  assert.ok(unfinished.signals.includes('unfinished'))
})

test('a problem the reply itself leaves open is pushed on, even after a real fix', () => {
  const verdict = decide(tracker({
    ...edited(1),
    lastAssistantText: '已修复登录过期的问题并通过测试。注册超时的问题没有修复，因为它出在上游网关。',
  }), 4, config)
  assert.equal(verdict.kind, 'act')
  assert.deepEqual(verdict.signals, ['open_problem'])

  const closed = decide(tracker({
    ...edited(1),
    lastAssistantText: '已修复登录过期的问题并通过测试：改动是把 > 改成 >=，12 项全部通过；没有未修复的问题遗留，回退用 git checkout 即可。',
  }), 4, config)
  assert.equal(closed, null)
})

test('a review is not repeated after a reminder unless the agent did more work', () => {
  const stalled = tracker({ ...edited(1), nudgesThisTurn: 1, actionCallsAfterNudge: 0, callsAfterNudge: 0, lastAssistantText: '改好了，应该没问题。' })
  assert.equal(decide(stalled, 4, config), null)

  const actedAgain = tracker({ ...edited(2), nudgesThisTurn: 1, actionCallsAfterNudge: 1, callsAfterNudge: 1, lastAssistantText: '改好了，应该没问题。' })
  const verdict = decide(actedAgain, 4, config)
  assert.equal(verdict.kind, 'review')
  assert.equal(verdict.stage, 2)
})

test('after a stall reminder, an explanation ends the loop but more testing escalates once', () => {
  const explained = tracker({ runCalls: 12, actionCalls: 12, nudgesThisTurn: 1, callsAfterNudge: 0, lastAssistantText: '这个修复需要你先决定是否改协议：方案 A 兼容旧客户端但多一层适配，方案 B 更干净但旧客户端要升级，我建议选 A。' })
  assert.equal(decide(explained, 4, config), null)

  const moreTesting = tracker({ runCalls: 15, actionCalls: 15, nudgesThisTurn: 1, callsAfterNudge: 3, lastAssistantText: '我又跑了三组测试，结果和之前一致：恰好过期的 token 仍然被放行，根因还是那个 > 判断，目前没有改动代码。' })
  const verdict = decide(moreTesting, 4, config)
  assert.equal(verdict.kind, 'act')
  assert.equal(verdict.stage, 2)
  assert.ok(verdict.signals.includes('analysis_only'))
  assert.equal(decide({ ...moreTesting, nudgesThisTurn: 2 }, 4, config), null)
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

test('feature switches can disable act, stall, review, and goal rounds independently', () => {
  const offer = tracker()
  assert.equal(decide(offer, 4, { ...config, act: false }), null)
  const ran = tracker({ runCalls: 12, actionCalls: 12, lastAssistantText: ANALYSIS })
  assert.equal(decide(ran, 4, { ...config, stall: false }), null, 'the stall check can be switched off')
  assert.equal(decide(ran, 4, { ...config, stall: undefined }).kind, 'act', 'a config that predates the switch keeps the default')
  const measured = goal({ readCalls: 9, runCalls: 21, writeCalls: 1, noteWrites: 1, actionCalls: 22, lastAssistantText: '对照实验跑完了：base 通过 3/4，agg1 通过 4/4，差距不显著，结果已记入进度文档。' })
  assert.equal(decide(measured, 4, { ...config, stall: false }), null)
  const risky = tracker({ ...edited(1), lastAssistantText: '改好了，应该没问题。' })
  assert.equal(decide(risky, 4, { ...config, reviewAfterAction: false }), null)
  assert.equal(decide(offer, 4, { ...config, enabled: false }), null)
  assert.equal(decide(goal(), 4, { ...config, goalRounds: false }), null, 'goal rounds can be left alone')
  assert.deepEqual(decide(goal(), 4, { ...config, stall: false }).signals, ['promise_without_action'], 'switching the stall check off leaves word-level deferral in place')
  assert.equal(decide(goal(), 4, { ...config, act: false }), null)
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
  assert.equal(decide(tracker({ ...edited(1), lastAssistantText: '改好了，应该没问题。', lastFinishKind: 'max-tokens' }), 4, config), null)
  const normal = decide(tracker({ lastFinishKind: 'stop' }), 4, config)
  assert.equal(normal.kind, 'act')
})

test('workspace-summary source changes end a goal stall even without a file-tool write', () => {
  const shellEdited = goal({
    readCalls: 2,
    runCalls: 3,
    writeCalls: 0,
    sourceWrites: 0,
    actionCalls: 3,
    workspaceFiles: 1,
    workspaceSourceFiles: 1,
    lastAssistantText: '对照实验跑完，补丁脚本已经执行，base 失败后修复成功，回归测试全部通过。',
  })
  assert.equal(decide(shellEdited, 4, config), null)

  const onlyArtifacts = goal({
    runCalls: 4,
    actionCalls: 4,
    workspaceFiles: 2,
    workspaceTestFiles: 1,
    workspaceNoteFiles: 1,
    lastAssistantText: '对照实验跑完了，base 通过 3/4，剩下那个失败的用例还没有修复。下一轮我将继续扩大样本。',
  })
  assert.deepEqual(decide(onlyArtifacts, 4, config)?.signals, ['promise_without_action', 'analysis_only', 'open_problem', 'deferred_work'])
})

test('after a reminder, repeated deferral or open problem gets the final notice unless a concrete blocker is named', () => {
  const reminded = {
    nudgesThisTurn: 1,
    actionCallsAfterNudge: 0,
    callsAfterNudge: 0,
    lastAssistantText: '仍未解决，下一轮我会继续修复这个问题。',
  }
  const verdict = decide(goal(reminded), 4, config)
  assert.equal(verdict?.kind, 'act')
  assert.equal(verdict?.stage, 2)
  assert.ok(verdict.signals.includes('deferred_work'))

  const explained = decide(goal({
    ...reminded,
    lastAssistantText: '这个修复需要你先决定是否兼容旧客户端：兼容就只改判断条件，不兼容就删掉旧分支。我建议只改判断条件，改动最小。',
  }), 4, config)
  assert.equal(explained, null)

  const testedAgain = decide(goal({
    ...reminded,
    callsAfterNudge: 3,
    actionCallsAfterNudge: 2,
    runCalls: 2,
    lastAssistantText: '又跑了一组测试，失败用例仍然存在，问题还没有解决。',
  }), 4, config)
  assert.equal(testedAgain?.stage, 2)
})

test('a pure question gets no act reminder, but an unverified should-run claim after tool use gets a review', () => {
  const question = tracker({
    humanText: '这个项目在 Windows 上能直接用吗？',
    readCalls: 3,
    runCalls: 5,
    actionCalls: 5,
    lastAssistantText: '离线命令应该能直接运行，环境看起来也齐全；真正执行评测时才需要连接桌面虚拟机，可以稍后确认。',
  })
  assert.equal(decide(question, 4, config)?.kind, 'review')
  assert.ok(decide(question, 4, config)?.signals.includes('hedge'))

  const honestLimitation = tracker({
    humanText: '这个项目在 Windows 上能直接用吗？',
    readCalls: 3,
    runCalls: 5,
    actionCalls: 5,
    lastAssistantText: '仍未验证的部分：本机没有桌面环境，所以没有跑过完整评测；其余静态检查、配置校验和逐项对比已经全部完成。',
  })
  assert.equal(decide(honestLimitation, 4, config), null)
})

test('open-ended improvement goals and instructions stall on tests and reports without source changes', () => {
  const tasks = [
    '提高这个规则分类器在困难样本上的准确率，并给出前后对比',
    '提升这个评分脚本的质量，把它的通过率做上去',
    '降低服务器的显存占用，同时不能让推理变慢',
    '把这个评测框架做得更可靠，能稳定跑完',
    '让 harness2 真正提升模型的 benchmark 成绩',
  ]
  const report = '本轮搭建了评测并跑了基线，对比结果已经写入 docs/report.md，代码改动还没有开始。'
  for (const task of tasks) {
    const asGoal = decide(tracker({
      humanText: task,
      goalObjective: task,
      instructionKind: 'goal',
      turnIsGoal: true,
      goalRound: 1,
      goalMaxRounds: 10,
      readCalls: 2,
      runCalls: 3,
      actionCalls: 5,
      writeCalls: 2,
      testWrites: 1,
      noteWrites: 1,
      lastAssistantText: report,
    }), 4, config)
    assert.equal(asGoal?.kind, 'act', `goal: ${task}`)
    assert.ok(asGoal?.signals.includes('analysis_only'), `goal signal: ${task}`)

    const asInstruction = decide(tracker({
      humanText: task,
      readCalls: 2,
      runCalls: 3,
      actionCalls: 5,
      writeCalls: 2,
      testWrites: 1,
      noteWrites: 1,
      lastAssistantText: report,
    }), 4, config)
    assert.equal(asInstruction?.kind, 'act', `instruction: ${task}`)
    assert.ok(asInstruction?.signals.includes('analysis_only'), `instruction signal: ${task}`)
  }
})

test('conclusion-only, monitoring, stop, retraction, and advice goals are not treated as change requests', () => {
  const goals = [
    '调研主流 agent 框架的评测方法，并整理成一份中文报告',
    '等训练结束并汇总 AP',
    '解释一下这个函数为什么慢',
    '对比 A 和 B 两种方案的优缺点',
    '评估这次实验的效果并写报告',
    '监控显存占用并汇报峰值',
    '只检查，不要修改',
    '不要修复，只解释原因',
    '如何提高准确率？',
    '算了，不改了，保持现状',
  ]
  for (const goal of goals) {
    const verdict = decide(tracker({
      humanText: goal,
      goalObjective: goal,
      instructionKind: 'goal',
      turnIsGoal: true,
      goalRound: 1,
      goalMaxRounds: 10,
      runCalls: 2,
      actionCalls: 2,
      writeCalls: 1,
      noteWrites: 1,
      lastAssistantText: '本轮整理了资料和结果，详细说明已写入 docs/report.md，没有改动源码。',
    }), 4, config)
    assert.equal(verdict, null, goal)
  }
})

test('completed work with an optional offer is not pushed, while a hedge still gets review', () => {
  const optional = '我修复了 auth.ts 并运行了测试，12 项全部通过。改动是把 > 改成 >=。如果你需要，我可以帮你运行一组回归测试。'
  assert.equal(decide(tracker({ ...edited(2), lastAssistantText: optional }), 4, config), null)
  const hedged = '已修复并测试通过。应该没问题。如果你需要，我可以帮你运行回归测试。'
  const verdict = decide(tracker({ ...edited(2), lastAssistantText: hedged }), 4, config)
  assert.equal(verdict.kind, 'review')
  assert.ok(verdict.signals.includes('hedge'))
})

test('completed work with a promise to verify still gets an action reminder', () => {
  const zh = decide(tracker({ ...edited(1), lastAssistantText: '我已经修复了 auth.ts 中的过期判断问题，并说明了回退方法。我会马上运行回归测试并把结果告诉你。' }), 4, config)
  assert.equal(zh.kind, 'act')
  assert.ok(zh.signals.includes('promise_without_action'))
  const en = decide(tracker({ ...edited(1), lastAssistantText: 'I have fixed the auth.ts bug and explained how to roll back it. I will run the test suite now and report the results.' }), 4, config)
  assert.equal(en.kind, 'act')
  assert.ok(en.signals.includes('promise_without_action'))
})

test('a test-only offer after only running commands is still a deferral', () => {
  const verdict = decide(tracker({ runCalls: 3, actionCalls: 3, lastAssistantText: '测试跑完了，2 项失败。如果需要，我可以帮你修复。' }), 4, config)
  assert.deepEqual(verdict.signals, ['offers_to_act', 'analysis_only'])
})

// ---- goal rounds ---------------------------------------------------------

test('a goal round that only measured and noted is pushed to change something', () => {
  const verdict = decide(goal({ readCalls: 9, runCalls: 21, writeCalls: 1, noteWrites: 1, actionCalls: 22 }), 4, config)
  assert.equal(verdict.kind, 'act')
  assert.equal(verdict.stage, 1)
  // "下一轮我将继续…" is a promise as well as a deferral, and the open failure is named outright.
  assert.deepEqual(verdict.signals, ['promise_without_action', 'analysis_only', 'open_problem', 'deferred_work'])
})

test('a goal round that changed project code is left alone', () => {
  const FIXED = '已把验收规则写进项目代码 adapter.py 并提交，复测 ifeval-1954 和 ifeval-181 均通过，回退用 git revert 即可。'
  assert.equal(decide(goal({ ...edited(1), lastAssistantText: FIXED }), 4, config), null)
  // The objective decides what counts as delivery: a new benchmark proves a bug, it does not fix it.
  assert.deepEqual(decide(goal({ writeCalls: 15, testWrites: 13, noteWrites: 2, actionCalls: 15, lastAssistantText: '对照实验跑完了：base 通过 3/4，agg1 通过 4/4，差距不显著，结果已记入进度文档，下一轮我将继续扩大样本。' }), 4, config).signals, ['promise_without_action', 'analysis_only', 'deferred_work'])
})

test('a goal round is actionable without passing the request classifier', () => {
  const quoted = goal({ humanText: OBJECTIVE, runCalls: 2, actionCalls: 2 })
  assert.equal(decide(quoted, 4, config).kind, 'act')
})

test('a research objective does not turn its notes into a stall', () => {
  const research = goal({
    humanText: '调研主流 agent 框架并整理成一份报告',
    goalObjective: '调研主流 agent 框架并整理成一份报告',
    writeCalls: 1,
    noteWrites: 1,
    actionCalls: 1,
    lastAssistantText: '已完成第一部分的调研并写进 docs/report.md，下一轮继续看剩下的框架。',
  })
  assert.equal(decide(research, 4, config), null)
})

test('a person steering inside a goal round is judged by the objective and their words together', () => {
  const steered = goal({
    instructionKind: 'user',
    humanText: '测试中出现的问题你要记得解决',
    readCalls: 6,
    runCalls: 17,
    writeCalls: 2,
    testWrites: 1,
    noteWrites: 1,
    actionCalls: 19,
    lastAssistantText: '扩大样本后 base 通过 12/13、agg1 通过 9/9，差距不显著；结果和判定都已记入进度文档，没有改动项目代码。',
  })
  const verdict = decide(steered, 4, config)
  assert.equal(verdict.kind, 'act')
  assert.deepEqual(verdict.signals, ['analysis_only'])
  // With goal reminders switched off, the person's own instruction still gets reminders.
  assert.equal(decide(steered, 4, { ...config, goalRounds: false }).kind, 'act')
  assert.equal(decide({ ...steered, writeCalls: 3, sourceWrites: 1, actionCalls: 20, lastAssistantText: '已把验收规则写进项目代码 adapter.py 并提交为 8bd5b18，复测 ifeval-1954 和 ifeval-181 均通过，回退用 git revert 即可。' }, 4, config), null)
})
