import test from 'node:test'
import assert from 'node:assert/strict'
import { detectDeferral, detectRisks, hasCjk, isActionableRequest, looksLikePlanOnly, stripExamples, visibleLength } from '../lib/detectors.js'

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

test('negated unfinished mentions are not risks, while real admissions still are', () => {
  assert.ok(!detectRisks('所有工作都已经收尾并验证通过，文件也已保存，没有未完成的 TODO 或遗留项需要处理。').includes('unfinished'))
  assert.ok(!detectRisks('Everything is wrapped up and verified; there are no remaining tasks or unfinished TODO items to report here.').includes('unfinished'))
  assert.ok(detectRisks('功能主体已经写好并通过编译，但目前只完成了一部分，后面的导出还没实现，有一个 TODO 留待处理。').includes('unfinished'))
  assert.ok(detectRisks('The form works, but the export feature is still incomplete; a TODO is left for the remaining work.').includes('unfinished'))
})
