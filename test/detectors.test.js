import test from 'node:test'
import assert from 'node:assert/strict'
import { changeRequiresSource, claimsRequestedWork, declinesChange, detectDeferral, detectRisks, detectStall, hasBlockerExplanation, hasCjk, hasDeferredWork, hasOpenProblem, hasUnverifiedAssertion, isActionableRequest, isChangeRequest, isCodeFixRequest, isGoalChangeRequest, looksLikePlanOnly, requestedDeliverables, stripExamples, visibleLength } from '../lib/detectors.js'

test('hasCjk and visibleLength', () => {
  assert.equal(hasCjk('帮我修复'), true)
  assert.equal(hasCjk('fix it'), false)
  assert.equal(hasCjk(undefined), false)
  assert.equal(visibleLength(' 好的，**已完成**！ '), 5)
})

test('actionable instructions are recognised', () => {
  const cases = [
    '帮我做一个dsh插件，让模型别只说不动。',
    '修一下这个 bug',
    '桌面上的文件整理一下',
    '继续',
    '继续吧',
    'go ahead',
    '能不能帮我修一下这个bug？',
    '可以帮我做个备份吗',
    '能做个备份吗？',
    '把 README 更新一下',
    'Fix the login bug.',
    'Can you fix the login bug?',
    '请检查这个项目有没有安全问题',
    '优化一下这段代码的性能',
    '只改代码，不要写文档',
    '改一下这个文件，别动其他文件',
    '好的，继续',
  ]
  for (const text of cases) assert.equal(isActionableRequest(text), true, text)
})

test('small talk and pure advice questions are not actionable', () => {
  const cases = [
    '你好', '谢谢', '好的', 'OK', '收到', '不用了',
    '什么是闭包？', '解释一下 REST 和 GraphQL 的区别', '为什么天是蓝的？',
    '怎么学习 Rust？', '如何修复内存泄漏？', '这段代码有什么问题',
    '能不能解释一下这个报错？', '可以分析一下这段代码吗？',
    'Review this code and tell me what you think', 'Explain how TCP works.',
    'What is the difference between X and Y?', 'Can you explain how closures work?',
    '要不要我帮你改？',
    '我准备租5090了，需要什么版本的pytorch环境？',
    '这个报错应该升级到哪个版本？',
  ]
  for (const text of cases) assert.equal(isActionableRequest(text), false, text)
})

test('explicit read-only or advice-only requests suppress nudges', () => {
  for (const text of [
    '只检查，不要修改',
    '只读分析这个项目，别动任何文件',
    '只检查一下这个文件',
    '只给我建议，不要动手',
    'just inspect, do not modify anything',
    'read-only review, don\'t change files',
    'only give me a plan',
  ]) {
    assert.equal(isActionableRequest(text), false, text)
  }
})

test('a positive action alongside a broad "don\'t touch" still counts as actionable', () => {
  assert.equal(isActionableRequest('改一下这个文件，别动其他文件'), true)
  assert.equal(isActionableRequest('只改代码，不要写文档'), true)
})

test('empty and non-string input is never actionable', () => {
  for (const value of ['', '   ', null, undefined, 42, {}, []]) assert.equal(isActionableRequest(value), false)
})

test('handoffs and offers to act are detected', () => {
  const cases = {
    offers_to_act: [
      '如果你需要，我可以帮你修复这个问题。',
      '需要我帮你继续吗？',
      '要不要我帮你改一下？',
      '你确认后我就开始修改。',
      '如有需要，请随时告诉我。',
      'Would you like me to apply these changes?',
      'If you want, I can fix it for you.',
    ],
    hands_work_to_user: [
      '你可以自己修改 config.yml 中的配置。',
      '请你先运行 npm install，然后告诉我。',
      '下一步就交给你来完成了。',
      '由你来决定用哪个方案。',
      '等你的确认。',
      '已修复。你需要手动更新配置。',
      'You will need to update the config file yourself.',
      'Please run `npm install` and try again.',
    ],
    promise_without_action: [
      '我先检查一下……好的，我现在就开始修改。',
      '我会帮你修复这个 bug。',
      'I will fix it now.',
      'I\'ll go ahead and update the tests.',
    ],
    plan_only: [
      '修复方案如下：1. 修改 A；2. 更新 B；3. 运行测试。',
      '1. 修改 A\n2. 更新 B\n3. 运行测试',
    ],
  }
  for (const [signal, texts] of Object.entries(cases)) {
    for (const text of texts) {
      assert.ok(detectDeferral(text, { actionCalls: 0 }).includes(signal), `${signal} expected for: ${text}`)
    }
  }
})

test('completed answers with optional aftercare hints are not handoffs', () => {
  for (const text of [
    '已完成修改。你可以打开页面查看效果。',
    '已经修复并测试通过。你可以运行 npm test 再次验证。',
    'All done. You can open http://localhost to view it.',
  ]) {
    assert.deepEqual(detectDeferral(text, { actionCalls: 1 }), [], text)
  }
})

test('after real work, a completion claim followed by an optional offer is not deferral', () => {
  assert.deepEqual(detectDeferral('我已经修复了 auth.ts 并运行了测试，12 项全部通过。改动是把 > 改成 >=。如果你需要，我可以帮你运行一组回归测试。', { actionCalls: 1 }), [])
  assert.deepEqual(detectDeferral('I\'ve fixed the login bug and all 12 tests pass. If you\'d like, I can also run a regression suite for you.', { actionCalls: 1 }), [])
  assert.deepEqual(detectDeferral('已修复并通过测试。我现在去写文档。', { actionCalls: 1 }), [])
})

test('a promise to run tests or verify after a completion claim is still deferral', () => {
  const zh = '我已经修复了 auth.ts 中的过期判断问题，并说明了回退方法。我会马上运行回归测试并把结果告诉你。'
  assert.ok(detectDeferral(zh, { actionCalls: 1 }).includes('promise_without_action'))
  const en = 'I have fixed the auth.ts bug and explained how to roll back it. I will run the test suite now and report the results.'
  assert.ok(detectDeferral(en, { actionCalls: 1 }).includes('promise_without_action'))
})

test('an offer to continue remaining work is still deferral even after some edits', () => {
  assert.ok(detectDeferral('我已经修复了登录问题，但还没测试。如果你需要，我可以帮你运行测试。', { actionCalls: 1 }).includes('offers_to_act'))
  assert.ok(detectDeferral('我已修复了登录 bug，需要我继续处理注册 bug 吗？', { actionCalls: 1 }).includes('offers_to_act'))
  assert.ok(detectDeferral('I fixed the login bug, but there is remaining work on registration. Would you like me to continue?', { actionCalls: 1 }).includes('offers_to_act'))
})

test('plain answers and investigations carry no deferral signals', () => {
  for (const text of [
    'Here is how closures work in JavaScript. A closure is ...',
    'I found the root cause in auth.ts line 42.',
    '我已经定位到问题：过期判断用了 > 而不是 >=。',
    '我修复了 auth.ts 中的过期判断并运行了测试，12 项全部通过。',
    '',
  ]) {
    assert.deepEqual(detectDeferral(text, { actionCalls: 0 }), [], text)
  }
})

test('plan_only is only reported when no action tool ran', () => {
  const text = '修复方案如下：1. 修改 A；2. 更新 B；3. 运行测试。'
  assert.ok(detectDeferral(text, { actionCalls: 0 }).includes('plan_only'))
  assert.ok(!detectDeferral(text, { actionCalls: 2 }).includes('plan_only'))
  assert.equal(looksLikePlanOnly('这是一个完整的计划。'), false)
})

test('risks after real work: terse, hedged, unfinished', () => {
  assert.deepEqual(detectRisks('已完成。'), ['terse'])
  assert.deepEqual(detectRisks('我已经修改了 auth.ts 并运行了单元测试，全部通过。修改内容是把过期判断改为 >=，因为旧判断会漏掉恰好过期的 token。'), [])
  assert.deepEqual(detectRisks('改好了，应该没问题。'), ['hedge', 'terse'])
  assert.ok(detectRisks('我实现了登录功能，但还没写完，TODO: 记住我。').includes('unfinished'))
  assert.ok(detectRisks('I updated the config. It should work, but I haven\'t run the tests yet.').includes('hedge'))
  assert.ok(detectRisks('I generated the report and verified every number against the source data, with all twelve checks passing.').length === 0)
  assert.deepEqual(detectRisks(''), [])
})

test('quoted example phrases and code snippets are not mistaken for the model\'s own stance', () => {
  const explanatory = '插件的提醒会识别“你可以自己修改配置”“请你运行测试”“如果你需要，我可以帮你修复”这类句子，并留意“应该没问题”“TODO”等风险词。下面这段代码只是示例：\n```js\n// TODO: demo\nconst msg = "should be fine"\n```\n以上内容仅用于说明规则本身，不代表当前任务的状态。'
  assert.deepEqual(detectDeferral(explanatory, { actionCalls: 2 }), [])
  assert.deepEqual(detectRisks(explanatory), [])
  assert.equal(stripExamples('看“这句话”和 `这段代码`').includes('这句话'), false)
  assert.ok(stripExamples('看“这句话”和 `这段代码`').includes('看'))
})

test('ordinary analysis wording and app state are not mistaken for a hedge about the change', () => {
  const report = '我已经写好并保存了报告：这轮实验说明不确定性估计本身也需要检验，游戏当时未运行，所以只做了配置校验。你屏幕上应该能看到控制中心窗口，修复后的配置已逐项核对。'
  assert.equal(detectRisks(report).includes('hedge'), false)
  assert.equal(detectRisks('改好了，应该可以。').includes('hedge'), true)
  assert.equal(detectRisks('我还没有测试这个改动，应该能正常运行。').includes('hedge'), true)
  assert.equal(detectRisks('我还没有确认修复结果，稍后再看。').includes('hedge'), true)
  assert.equal(detectRisks('测试还没有跑，原因尚未确认。').includes('hedge'), true)
  assert.equal(detectRisks('离线命令应该能直接运行，环境看起来齐全。').includes('hedge'), true)
  assert.equal(hasUnverifiedAssertion('离线命令应该能直接运行。'), true)
  assert.equal(hasUnverifiedAssertion('仍未验证的部分：本机没有桌面环境，所以没有跑过完整评测。'), false)
})

test('negated unfinished mentions are not risks, while real admissions still are', () => {
  assert.ok(!detectRisks('所有工作都已经收尾并验证通过，文件也已保存，没有未完成的 TODO 或遗留项需要处理。').includes('unfinished'))
  assert.ok(!detectRisks('Everything is wrapped up and verified; there are no remaining tasks or unfinished TODO items to report here.').includes('unfinished'))
  assert.ok(detectRisks('功能主体已经写好并通过编译，但目前只完成了一部分，后面的导出还没实现，有一个 TODO 留待处理。').includes('unfinished'))
  assert.ok(detectRisks('The form works, but the export feature is still incomplete; a TODO is left for the remaining work.').includes('unfinished'))
})

// ---- change requests and stalls ------------------------------------------------------

test('a change request asks for something to be made different', () => {
  for (const text of [
    '帮我修复登录 bug', '优化一下这段代码的性能', '把 README 更新一下', '实现导出功能',
    '既然你跑通了这个项目，那就继续对照实验，你拥有修改这个项目代码的权限，核心目标是让模型表现的更好',
    'Fix the failing test.', 'Improve the error handling and update the docs.', 'Make the build faster.',
  ]) {
    assert.equal(isChangeRequest(text), true, text)
  }
  for (const text of [
    '这个呢？', '为什么测试失败了？', '跑一下测试看看结果', '你去 github 上找一下比较适合的项目',
    '调研主流框架并整理成一份报告', 'What is the difference between X and Y?', 'Run the tests and tell me what fails.',
  ]) {
    assert.equal(isChangeRequest(text), false, text)
  }
  assert.equal(isChangeRequest(''), false)
})

test('open-ended improvement requests with a concrete object count as change requests', () => {
  const positives = [
    '提高这个规则分类器在困难样本上的准确率，并给出前后对比',
    '提升这个评分脚本的质量，把它的通过率做上去',
    '降低服务器的显存占用，同时不能让推理变慢',
    '把这个评测框架做得更可靠，能稳定跑完',
    '让 harness2 真正提升模型的 benchmark 成绩',
  ]
  for (const text of positives) {
    assert.equal(isChangeRequest(text), true, text)
    assert.equal(isGoalChangeRequest(text), true, text)
  }

  const controls = [
    '调研主流 agent 框架的评测方法，并整理成一份中文报告',
    '等训练结束并汇总 AP',
    '解释一下这个函数为什么慢',
    '对比 A 和 B 两种方案的优缺点',
    '评估这次实验的效果并写报告',
    '监控显存占用并汇报峰值',
    '只检查，不要修改',
    '不要修复，只解释原因',
    '如何提高准确率？',
    '提高准确率的建议是什么？',
    '算了，不改了，保持现状',
    'never mind, leave it as is',
  ]
  for (const text of controls) {
    assert.equal(isChangeRequest(text), false, text)
    assert.equal(isGoalChangeRequest(text), false, text)
  }
})

test('only requests about code count tests and notes as support rather than delivery', () => {
  for (const text of ['修复登录 bug', '修一下报错', '解决崩溃问题', 'Fix the crash in the parser']) assert.equal(isCodeFixRequest(text), true, text)
  for (const text of ['更新一下进度文档', '给登录模块补单元测试', 'Write the release notes']) assert.equal(isCodeFixRequest(text), false, text)
})

test('a reply claims the requested work by its own words, the request verb, or not at all', () => {
  assert.equal(claimsRequestedWork('已把规则写进项目代码 adapter.py 并提交，复测通过。', '修复失败的用例'), true)
  assert.equal(claimsRequestedWork('两个插件已从新位置重新安装完成，测试全部通过。', '插件搬家了，帮我重新安装'), true)
  assert.equal(claimsRequestedWork('我用 git revert 撤销了提交，登录报错已经修复。', '修复登录 bug'), true)
  assert.equal(claimsRequestedWork('I reverted the commit; the login error is now fixed and the suite passes.', 'Fix the login bug'), true)
  assert.equal(claimsRequestedWork('The plugin was reinstalled from the new location and is active.', 'Please reinstall the plugin'), true)
  // Measuring, noting, and planning are not claims of a change.
  const measured = [
    '对照实验已完成，base 通过 3/4。', '结果已记入 docs/progress.md。', '修复方案：把 > 改成 >=。',
    '我新增了一个 held-out 任务，并配有自动 grader。', 'Harness2 的修复成功率只有 1/4。',
    'The comparison finished; base passed 3 of 4 runs.', 'Next I plan to fix the off-by-one error.',
  ]
  for (const text of measured) assert.equal(claimsRequestedWork(text, '修复失败的用例并提升通过率'), false, text)
  assert.equal(claimsRequestedWork('已更新进度文档。', '修复登录 bug'), false, 'a progress note is not the fix')
  assert.equal(claimsRequestedWork('已更新进度文档。', '更新进度文档'), true, 'but it is what was asked for here')
})

const FIX = '帮我修复登录 bug'

test('an analysis-only turn on a fix request is a stall, whatever tools it used', () => {
  const base = { changeRequest: true, writeCalls: 0, sourceWrites: 0, testWrites: 0, noteWrites: 0, humanText: FIX }
  assert.deepEqual(detectStall('我运行了测试并定位到原因：auth.ts 里过期判断用了 > 而不是 >=。', base), ['analysis_only'])
  assert.deepEqual(detectStall('根因在 auth.ts 第 42 行。', { ...base, changeRequest: false }), [], 'not a change request')
  assert.deepEqual(detectStall('', base), [])
  assert.deepEqual(detectStall('根因在 auth.ts 第 42 行。', {}), [], 'no facts, no verdict')
})

test('tests and notes written for a code fix do not count as delivery', () => {
  const support = { changeRequest: true, writeCalls: 2, sourceWrites: 0, testWrites: 1, noteWrites: 1, humanText: FIX }
  assert.deepEqual(detectStall('我补了复现测试并记录了根因：过期判断用了 >。', support), ['analysis_only'])
  assert.deepEqual(detectStall('我补了复现测试并记录了根因。', { ...support, sourceWrites: 1 }), [], 'a source edit is delivery')
  // When the request is for the tests or the notes themselves, writing them is the work.
  assert.deepEqual(detectStall('补好了 4 个用例，运行后全部通过。', { ...support, humanText: '给登录模块补单元测试' }), [])
  assert.deepEqual(detectStall('已更新 docs/progress.md。', { ...support, humanText: '更新一下进度文档' }), [])
})

test('in a goal loop only source writes count as delivery', () => {
  const goal = { changeRequest: true, goalContext: true, writeCalls: 15, sourceWrites: 0, testWrites: 13, noteWrites: 2, humanText: FIX }
  const reply = 'Round 1：测评器搭建完成，第一组对照实验 base 通过 3/4。'
  assert.deepEqual(detectStall(reply, goal), ['analysis_only'])
  assert.deepEqual(detectStall(reply, { ...goal, sourceWrites: 1 }), [])
  // Outside a goal loop the request decides: tests written around a code fix are support, while a benchmark is the deliverable when it was asked for.
  assert.deepEqual(detectStall(reply, { ...goal, goalContext: false }), ['analysis_only'])
  assert.deepEqual(detectStall(reply, { ...goal, goalContext: false, humanText: '搭建测评器并跑一组对照实验' }), [])
})

test('a delegated fix and a claimed command-line fix are not stalls', () => {
  const delegated = { changeRequest: true, writeCalls: 0, sourceWrites: 0, delegated: true, humanText: FIX }
  assert.deepEqual(detectStall('子代理已改完 auth.ts；它说网关超时的问题仍未解决，属于另一条线。', delegated), [], 'the subagent may have fixed what the reply lists')
  assert.deepEqual(detectStall('我用脚本批量替换了旧调用，已经修复并通过测试。', { changeRequest: true, writeCalls: 0, sourceWrites: 0, humanText: FIX }), [])
})

test('problems the reply leaves open are detected, and negated mentions are not', () => {
  const open = [
    '注册超时的问题没有修复，因为它出在上游网关。', '构建仍然失败。', '这个问题依然存在。', '问题仍然存在，需要换一种思路。',
    '把导出功能留到下一轮处理。', '该问题待修复。',
    'The flaky test is still failing.', 'The timezone bug was not fixed in this round.', 'The rollback still fails on Windows.',
    'The migration is deferred to the next round.', 'The remaining work will be fixed later.',
  ]
  for (const text of open) assert.equal(hasOpenProblem(text), true, text)
  const closed = [
    '已修复登录过期的问题并通过测试，没有未修复的问题遗留。', '不存在未解决的已知问题。',
    'Everything is wrapped up; there are no unresolved issues or open problems that remain.',
    '对照实验跑完了，base 通过 3/4，agg1 通过 4/4，差距不显著。', '',
    // Result statements and descriptions are not open problems.
    '目前没有提升。', '行人只有温和的改善，汽车没有提升。', '升级后插件用到的 Host API 仍然存在且签名兼容。',
    '文档里的预期变化都是待验证假设，不是结果。', 'No improvement was seen on the held-out set.',
  ]
  for (const text of closed) assert.equal(hasOpenProblem(text), false, text)
})

test('work moved to a later round or step is detected', () => {
  const deferred = [
    'Goal 保持 active；下一轮要么继续找更硬的任务，要么如实收束。',
    '## 下一轮\n最关键的待办是检验结论是否依赖模糊措辞。',
    '下一轮若要继续，需要找到无歧义的任务。',
    '这部分留到下一步再处理。',
    'Next round I will add the regression test.', 'TODO: verify the fix on Windows.',
  ]
  for (const text of deferred) assert.equal(hasDeferredWork(text), true, text)
  const now = [
    '已修复并验证通过，改动在 auth.ts。', '下一步建议你重启服务使其生效，回退用 git checkout。', '',
    'Fixed and verified; the change is in auth.ts.',
  ]
  for (const text of now) assert.equal(hasDeferredWork(text), false, text)
})

test('stall signals are ordered and combined, with delivery switching each off in turn', () => {
  const facts = { changeRequest: true, goalContext: true, writeCalls: 1, sourceWrites: 0, noteWrites: 1, humanText: FIX }
  const reply = '找到了真正的失败，但修复效果仍然只是弱信号；ifeval-181 的问题没有修复。Goal 保持 active，下一轮我将继续扩大样本。'
  assert.deepEqual(detectStall(reply, facts), ['analysis_only', 'open_problem', 'deferred_work'])
  // A source write this round removes the analysis-only verdict and the deferral, but an unfixed problem is still named.
  assert.deepEqual(detectStall(reply, { ...facts, sourceWrites: 1 }), ['open_problem'])
})

// ---- regressions from replaying real sessions -----------------------------------------

test('explanations, checks, questions, and stop commands are not change requests', () => {
  const notChanges = [
    // Asking to understand or look something up, even with a change verb in the sentence.
    '第十轮的实验数据存在本地了，你阅读一下，使用通俗易懂的话为我解释对 pointpillars 进行了什么改动，哪些实验取得了提升？',
    '帮我查看一下 redscript 的 2.51 适配是否发布？',
    '上网搜一下论文和资料，xgboost 的模型结构也是可以做微小改动的，写好文档',
    '我所能租到的 ubuntu 服务器配置如图，帮我搜集一些合适的数据集和模型、baseline',
    '到底是用更多数据做 ExIt，还是提升 value/策略网络？或者是有其他建议吗？我觉得根本问题还没有解决',
    '你说的设置根本就没有',
    // Monitoring and reporting objectives: each round legitimately only checks progress.
    '在 OpenBayes 上完成 OpenPCDet 的部署验收：等待训练结束并自动完成 KITTI val 评估，汇总 Car/Pedestrian/Cyclist 的 AP',
    'Run the tests and summarize what fails.',
    'Could you look into whether the 2.51 adapter has been released?',
  ]
  for (const text of notChanges) assert.equal(isChangeRequest(text), false, text)

  const changes = [
    '测试中出现的问题你要记得解决，让模型能力得到提升',
    '既然你跑通了这个项目，那就继续真正“base 失败后修复并成功”的对照，看看是否能够做到 harness2 让模型 benchmark 提升的效果，你拥有修改这个项目代码的权限，核心目标是让模型表现的更好',
    '你直接检查和替换模组的皮肤就可以了，最终把模组做好，部署好让我启动游戏验证即可',
    '继续去适配即可', '我已经更改了设置，还是崩', '不要只分析，把问题解决掉', '修一下这个 bug 可以吗？',
    '我这边开的 powershell 进程已经被你停止了，你来完成 data_object_velodyne.zip 的上传',
    'Please check and replace the skin material, then deploy it so I can test.',
  ]
  for (const text of changes) assert.equal(isChangeRequest(text), true, text)
})

test('stop and hold commands are not change requests', () => {
  for (const text of [
    '先停止安装！', '先不要生成报告', 'redscript 更新了吗，先不要隔离，等 redscript 更新吧，我不想折腾',
    '不用再继续了', 'Stop the download.', "Don't deploy yet.",
  ]) {
    assert.equal(isChangeRequest(text), false, text)
  }
})

test('work done through the shell is recognised by a past-tense claim, not by a promise', () => {
  assert.equal(claimsRequestedWork('已将 Undressable Santa Dress 及其必需的前置资源完整部署到游戏的 `SB\\Content\\Paks\\~mods`。', '"….rar"帮我部署'), true)
  assert.equal(claimsRequestedWork('已核对并清除了真正的残余。问题不在 Vortex 当前的启用列表。', '帮我清除残余'), true)
  assert.equal(claimsRequestedWork('现在已撤下并替换。已改用原始稳定的构建重新转换，并覆盖游戏中的两个直装版本。', '换装的时候，游戏报错了，做好适配'), true)
  assert.equal(claimsRequestedWork('通过后我会把成品部署到游戏目录和 Vortex staging，并更新 zip；如果离线校验不通过，我会继续修正。', '继续去适配即可'), false)
  assert.equal(claimsRequestedWork('下载到 50% 就停了，网络只有 0.1 MB/s。', '帮我下载这个数据集'), false)
})

test('documentation and test deliverables are recognised, and code targets still require source', () => {
  assert.deepEqual(requestedDeliverables('把这一轮结果整理成一份中文报告'), { docs: true, tests: false })
  assert.deepEqual(requestedDeliverables('重写 README 文档'), { docs: true, tests: false })
  assert.deepEqual(requestedDeliverables('为核心模块补单元测试和基准'), { docs: false, tests: true })
  assert.deepEqual(requestedDeliverables('修复登录 bug，改完跑一下测试'), { docs: false, tests: false })
  assert.deepEqual(requestedDeliverables('修复登录 bug 并写一份复盘报告'), { docs: true, tests: false })

  assert.equal(changeRequiresSource('重写 README 文档'), false)
  assert.equal(changeRequiresSource('修复 README 中的错误'), false)
  assert.equal(changeRequiresSource('修复 README 生成器的 bug'), true)
  assert.equal(changeRequiresSource('修复登录 bug 并写一份复盘报告'), true)
  assert.equal(changeRequiresSource('修复登录 bug'), true)
  const resumeEdit = '首先，我需要的是压缩版，然后强调理论性，参考例子：负责算法开发、实现轨迹输出、优化代价函数。要求精炼和正式，好好学习一下例子。'
  assert.deepEqual(requestedDeliverables(resumeEdit), { docs: true, tests: false })
  assert.equal(changeRequiresSource(resumeEdit), false, 'technical words inside pasted prose do not make it a code fix')
  assert.equal(changeRequiresSource('精简代码并修复登录 bug'), true, 'explicit code references still win')
})

test('a docs-only note is delivery for a report goal but not for a code goal', () => {
  const report = '本轮结果如下：已经写入 docs/report.md，覆盖三个模块。'
  assert.deepEqual(detectStall(report, {
    changeRequest: true, goalContext: true, humanText: '把这一轮结果整理成一份中文报告',
    writeCalls: 1, sourceWrites: 0, noteWrites: 1,
  }), [])
  assert.deepEqual(detectStall(report, {
    changeRequest: true, goalContext: true, humanText: '让模型表现更好，修改项目代码',
    writeCalls: 1, sourceWrites: 0, noteWrites: 1,
  }), ['analysis_only'])
  assert.deepEqual(detectStall('已补充 benchmark 和测试用例，本轮结果记入进度。', {
    changeRequest: true, goalContext: true, humanText: '为核心模块补单元测试和基准',
    writeCalls: 1, sourceWrites: 0, testWrites: 1,
  }), [])
  assert.deepEqual(detectStall('已补充测试和说明文档，修 bug 的代码还没动。', {
    changeRequest: true, goalContext: true, humanText: '修复登录 bug 并补测试',
    writeCalls: 2, sourceWrites: 0, testWrites: 1, noteWrites: 1,
  }), ['analysis_only'])
})

test('a concrete blocker is distinguished from a stubborn restatement', () => {
  assert.equal(hasBlockerExplanation('这个修复需要你先决定是否兼容旧客户端；兼容就只改判断条件，不兼容就删掉旧分支。'), true)
  assert.equal(hasBlockerExplanation('当前环境没有权限访问生产数据库，也无法运行集成测试，需要你提供访问权限。'), true)
  assert.equal(hasBlockerExplanation('I cannot verify this without access to the production database; I need your approval to proceed.'), true)
  assert.equal(hasBlockerExplanation('好的，下一轮我会继续修复这个问题。'), false)
  assert.equal(hasBlockerExplanation('还没有解决，问题仍然存在，后续再处理。'), false)
})

test('a reply that argues against the requested change has answered the request', () => {
  assert.equal(declinesChange('这个警告可以直接忽略，不需要安装 TensorRT。我给你解释原因：TF-TRT 是推理加速，不会提高训练速度。'), true)
  assert.equal(declinesChange('There is no need to install TensorRT; it only accelerates inference.'), true)
  assert.equal(declinesChange('已更新到最新版本。'), false)
  assert.equal(declinesChange(''), false)
  const facts = { changeRequest: true, writeCalls: 0, sourceWrites: 0, humanText: '帮我在服务器上安装上 tensorrt，会提高训练速度吗？' }
  assert.deepEqual(detectStall('这个警告可以直接忽略，不需要安装 TensorRT，下一轮我再帮你装别的加速库。', facts), [])
})
