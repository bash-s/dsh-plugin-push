import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { validateConfig } from '../lib/config.js'

function createHost() {
  const listeners = new Map()
  const effects = []
  const sections = []
  const commands = []
  const warnings = []
  const ctx = {
    logger: { warn: (message) => warnings.push(String(message)) },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return dispose
    },
    on(event, handler) {
      const list = listeners.get(event) ?? []
      list.push(handler)
      listeners.set(event, list)
      return () => {
        const index = list.indexOf(handler)
        if (index >= 0) list.splice(index, 1)
      }
    },
    get(name) {
      if (name === 'systemPrompt') {
        return {
          section(section) {
            sections.push(section)
            return () => {
              const index = sections.indexOf(section)
              if (index >= 0) sections.splice(index, 1)
            }
          },
        }
      }
      if (name === 'commands') {
        return {
          register(definition) {
            commands.push(definition)
            return () => {
              const index = commands.indexOf(definition)
              if (index >= 0) commands.splice(index, 1)
            }
          },
        }
      }
      return undefined
    },
  }
  return {
    ctx,
    sections,
    commands,
    warnings,
    listeners,
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload)
    },
    async stop() {
      for (const dispose of effects.reverse()) dispose()
      effects.length = 0
    },
  }
}

function createAgent(host, options = {}) {
  let selection = { provider: options.provider ?? 'deepseek-account', model: options.model ?? 'deepseek-flash' }
  const id = options.id ?? 'session-1'
  const events = []
  const steered = []
  const signal = new AbortController()
  const api = {
    id,
    signal,
    events,
    steered,
    append(type, data) {
      const event = { seq: events.length, time: events.length + 1, type, data }
      events.push(event)
      return event
    },
    turnStart(turn, step = 1) {
      api.append('turn/start', { turn })
      api.append('step/start', { turn, step })
    },
    human(text, turn = 1) {
      api.append('user/message', {
        id: `human-${events.length}`,
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      })
    },
    delegate(text) {
      api.append('user/message', {
        id: `delegated-${events.length}`,
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'agent-message', sender: { id: 'parent' } },
      })
    },
    assistant(text, extra = {}) {
      const content = []
      if (text.length > 0) content.push({ type: 'text', text })
      for (const name of extra.toolCalls ?? []) content.push({ type: 'tool-call', id: `call-${events.length}`, name, arguments: '{}' })
      const stream = extra.finishKind === undefined
        ? []
        : [{ type: 'chunk', time: 1, chunk: { type: 'finish', reason: { kind: extra.finishKind } } }]
      api.append('assistant/message', {
        turn: extra.turn ?? 1,
        step: extra.step ?? 1,
        message: { id: `assistant-${events.length}`, role: 'assistant', content, source: { kind: 'model', provider: selection.provider, model: selection.model } },
        stream,
      })
    },
    tool(name) {
      api.append('tool/call', { turn: 1, step: 1, callId: `call-${events.length}`, name, arguments: '{}' })
    },
    readOnlyTurn(text, tools = ['read']) {
      api.assistant('我先读一下相关文件。', { toolCalls: tools })
      for (const tool of tools) api.tool(tool)
      api.assistant(text)
    },
    admit(message) {
      api.append('user/message', message)
    },
    setModel(model, provider = selection.provider) {
      selection = { provider, model }
      api.agent.options = selection
    },
  }
  api.agent = {
    id,
    options: selection,
    model: { current: () => selection },
    session: {
      id,
      header: options.header ?? { version: 4, id, createdAt: 0, isSeeded: false },
      readEvents: options.readEvents ?? (async (from = 0) => events.filter((event) => event.seq >= from)),
    },
    steer(message) {
      steered.push(message)
      // The real session records the message when the next step claims it; tests admit it explicitly.
    },
  }
  return api
}

async function hostWith(config = {}) {
  const host = createHost()
  apply(host.ctx, validateConfig(config).value)
  return host
}

test('registers one doctrine section scoped to matching models', async () => {
  const host = await hostWith()
  assert.equal(host.sections.length, 1)
  const section = host.sections[0]
  assert.equal(section.name, 'push:doctrine')
  assert.equal(section.order, 720)
  assert.equal(section.interpolate, false)

  const flash = createAgent(host)
  const text = section.text({ agent: flash.agent, modelSelection: { provider: 'deepseek-account', model: 'deepseek-flash' } })
  assert.ok(text.includes('Push：把事做成'))
  assert.ok(text.includes('AGENTS.md'))
  assert.ok(text.includes('先备份再改'))
  assert.ok(text.includes('模糊指令按最佳方案做'))

  assert.ok(section.text({ agent: flash.agent, modelSelection: { provider: 'deepseek-account', model: 'DeepSeek-V4.1-Flash-1214' } }).includes('Push'))
  assert.equal(section.text({ agent: flash.agent, modelSelection: { provider: 'deepseek-account', model: 'deepseek-chat' } }), '')
  assert.equal(section.text({ agent: flash.agent, modelSelection: undefined }).includes('Push'), true, 'falls back to agent.model.current()')
  assert.equal(section.text({}), '', 'diagnostics without an agent or selection stay empty')
  await host.stop()
  assert.equal(host.sections.length, 0)
  assert.equal(host.listeners.get('agent/turn-stopping')?.length ?? 0, 0)
})

test('doctrine language and extra rules are configurable', async () => {
  const host = await hostWith({ prompt: { language: 'en', extra: 'Always mention rollback.' } })
  const text = host.sections[0].text({ modelSelection: { model: 'deepseek-flash' } })
  assert.ok(text.startsWith('## Push: finish the job'))
  assert.ok(text.endsWith('Always mention rollback.'))
  await host.stop()
})

test('plan-only offer: steers act stage 1, escalates to stage 2, then stops at the cap', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(1)
  a.human('帮我修复登录页面的 bug，改完跑一下测试。')
  a.readOnlyTurn('原因找到了：auth.ts 里过期判断用了 >。如果你需要，我可以帮你修复 auth.ts 并运行测试。')

  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  const first = a.steered[0]
  assert.equal(first.role, 'user')
  assert.equal(first.source.kind, 'push')
  assert.equal(first.source.form, 'notice')
  assert.equal(first.source.nudge, 'act')
  assert.equal(first.source.stage, 1)
  assert.ok(first.content[0].text.includes('[Push 提醒 1/2]'))
  assert.ok(first.content[0].text.includes('只做了只读调查'))
  assert.ok(first.content[0].text.includes('检测到的信号：停在征求同意或"我可以帮你"上，而不是直接动手。'))
  assert.ok(first.source.summary.includes('Push 提醒 1/2'))
  assert.ok(first.source.summary.includes('在征求同意而非行动'))

  // The next step claims the reminder, then the model again stops at an offer.
  a.admit(first)
  a.assistant('我确认了原因。需要我帮你修改 auth.ts 吗？')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 2)
  const second = a.steered[1]
  assert.equal(second.source.stage, 2)
  assert.ok(second.content[0].text.includes('[Push 提醒 2/2，最后一次]'))
  assert.ok(second.content[0].text.includes('没有检测到执行类工具调用'))

  // A third stall in the same turn gets no further reminder.
  a.admit(second)
  a.assistant('好的，需要我帮你开始吗？')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 2)
  await host.stop()
})

test('a clean, verified final answer after real edits is left alone', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(1)
  a.human('帮我修复登录 bug')
  a.assistant('我来改 auth.ts。', { toolCalls: ['edit'] })
  a.tool('edit')
  a.assistant('我已经修复了 auth.ts 的过期判断并运行了 npm test，12 项全部通过。改动是把 > 改成 >=，因为旧判断会漏掉恰好过期的 token；需要回退时执行 git checkout -- auth.ts 即可。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 0)
  await host.stop()
})

test('after real work, a hedged or terse answer gets review; a verified follow-up ends the loop', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(1)
  a.human('帮我修复登录 bug')
  a.assistant('我来改 auth.ts。', { toolCalls: ['edit'] })
  a.tool('edit')
  a.assistant('改好了，应该没问题。')

  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  assert.equal(a.steered[0].source.nudge, 'review')
  assert.equal(a.steered[0].source.stage, 1)
  assert.ok(a.steered[0].content[0].text.includes('[Push 终检]'))
  assert.ok(a.steered[0].content[0].text.includes('AGENTS.md'))
  assert.ok(a.steered[0].content[0].text.includes('检测到的信号：'))
  assert.ok(a.steered[0].content[0].text.includes('答复过短') && a.steered[0].content[0].text.includes('结论含糊或没有经过实际验证'))
  assert.ok(a.steered[0].source.summary.includes('终检'))
  assert.ok(a.steered[0].source.summary.includes('答复过短'))

  // The model responds honestly with verification and a plain explanation.
  a.admit(a.steered[0])
  a.assistant('我重新运行了 npm test，12 项全部通过。改动是把 auth.ts 中过期判断的 > 改为 >=，避免漏掉恰好过期的登录。想回退时运行 git checkout -- auth.ts 即可；没有新的教训需要记录。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  await host.stop()
})

test('non-matching models are skipped, and a later matching model is picked up from the same log', async () => {
  const host = await hostWith()
  const a = createAgent(host, { model: 'deepseek-chat' })
  a.turnStart(1)
  a.human('帮我修复登录 bug')
  a.readOnlyTurn('如果你需要，我可以帮你修复 auth.ts。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 0)
  a.setModel('deepseek-v4.1-flash-1214', 'deepseek-account')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  assert.equal(a.steered[0].source.nudge, 'act')
  await host.stop()
})

test('plan mode, read-only human requests, aborted turns, and non-actionable chat are skipped', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(1)
  a.append('plan/mode', { active: true })
  a.human('帮我修复登录 bug')
  a.readOnlyTurn('如果你需要，我可以帮你修复。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 0)

  const b = createAgent(host, { id: 'session-2' })
  b.turnStart(1)
  b.human('只检查，不要修改，告诉我有什么问题。')
  b.readOnlyTurn('你可以自己修改 auth.ts 的过期判断。')
  await host.emit('agent/turn-stopping', { agent: b.agent, turn: 1, signal: b.signal.signal })
  assert.equal(b.steered.length, 0)

  const c = createAgent(host, { id: 'session-3' })
  c.turnStart(1)
  c.human('帮我修复登录 bug')
  c.readOnlyTurn('如果你需要，我可以帮你修复。')
  c.signal.abort()
  await host.emit('agent/turn-stopping', { agent: c.agent, turn: 1, signal: c.signal.signal })
  assert.equal(c.steered.length, 0)

  const d = createAgent(host, { id: 'session-4' })
  d.turnStart(1)
  d.human('你好')
  d.assistant('你好！有什么我可以帮你的吗？')
  await host.emit('agent/turn-stopping', { agent: d.agent, turn: 1, signal: d.signal.signal })
  assert.equal(d.steered.length, 0)
  await host.stop()
})

test('includeSubagents controls nudging subagent child sessions', async () => {
  const excludedHost = await hostWith({ includeSubagents: false })
  const excluded = createAgent(excludedHost, { id: 'child-1', header: { version: 4, id: 'child-1', createdAt: 0, isSeeded: false, origin: 'subagent', delegationDepth: 1 } })
  excluded.turnStart(1)
  excluded.delegate('请在项目中找到登录入口并修复过期判断')
  excluded.readOnlyTurn('如果你需要，我可以帮你修复。')
  assert.equal(excludedHost.sections[0].text({ agent: excluded.agent, modelSelection: { model: 'deepseek-flash' } }), '')
  await excludedHost.emit('agent/turn-stopping', { agent: excluded.agent, turn: 1, signal: excluded.signal.signal })
  assert.equal(excluded.steered.length, 0)
  await excludedHost.stop()

  const includedHost = await hostWith({ includeSubagents: true })
  const included = createAgent(includedHost, { id: 'child-2', header: { version: 4, id: 'child-2', createdAt: 0, isSeeded: false, origin: 'subagent', delegationDepth: 1 } })
  included.turnStart(1)
  included.delegate('请在项目中找到登录入口并修复过期判断')
  included.readOnlyTurn('如果你需要，我可以帮你修复。')
  assert.ok(includedHost.sections[0].text({ agent: included.agent, modelSelection: { model: 'deepseek-flash' } }).includes('Push'))
  await includedHost.emit('agent/turn-stopping', { agent: included.agent, turn: 1, signal: included.signal.signal })
  assert.equal(included.steered.length, 1)
  await includedHost.stop()
})

test('a log read failure is contained and never breaks the turn', async () => {
  const host = await hostWith()
  const a = createAgent(host, { readEvents: async () => { throw new Error('disk offline') } })
  a.turnStart(1)
  a.human('帮我修复登录 bug')
  a.readOnlyTurn('如果你需要，我可以帮你修复。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 0)
  assert.ok(host.warnings.some((message) => message.includes('disk offline')))
  await host.stop()
})

test('/push status, off, on, and invalid arguments', async () => {
  const host = await hostWith()
  assert.equal(host.commands.length, 1)
  assert.equal(host.commands[0].name, 'push')
  assert.ok(host.commands[0].description.includes('/push'))
  const a = createAgent(host)
  const run = (rawInput) => host.commands[0].handler({ commandId: 'cmd', agent: a.agent, rawInput, attachments: [], signal: a.signal.signal })

  const status = run('status')
  assert.equal(status.kind, 'success')
  assert.ok(status.text.includes('deepseek-flash'))
  assert.ok(status.text.includes('匹配'))
  assert.ok(status.text.includes('已注册生效'))
  assert.ok(status.text.includes('已挂载'))
  assert.ok(status.text.includes('每条人指令最多 2 次提醒'))
  assert.ok(status.text.includes('已触发提醒：0 次'))

  const quiet = run('quiet')
  assert.equal(quiet.kind, 'success')
  assert.ok(quiet.text.includes('安静模式'))
  assert.ok(host.sections[0].text({ agent: a.agent, modelSelection: { model: 'deepseek-flash' } }).includes('Push'), 'quiet keeps the doctrine')
  assert.ok(run('status').text.includes('安静模式'))

  a.turnStart(1)
  a.human('帮我修复登录 bug')
  a.readOnlyTurn('如果你需要，我可以帮你修复。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 0, 'quiet mode skips reminders')

  const off = run('off')
  assert.equal(off.kind, 'success')
  assert.equal(host.sections[0].text({ agent: a.agent, modelSelection: { model: 'deepseek-flash' } }), '')
  assert.ok(run('').text.includes('已暂停'))

  a.turnStart(1)
  a.human('帮我修复登录 bug')
  a.readOnlyTurn('如果你需要，我可以帮你修复。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 0)

  const on = run('on')
  assert.equal(on.kind, 'success')
  assert.ok(host.sections[0].text({ agent: a.agent, modelSelection: { model: 'deepseek-flash' } }).includes('Push'))
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  const after = run('')
  assert.ok(after.text.includes('本会话已触发提醒：1 次'))
  assert.ok(after.text.includes('最近一次：行动提醒 第 1/2 次'))
  assert.ok(after.text.includes('在征求同意而非行动'))

  const bad = run('maybe')
  assert.equal(bad.kind, 'error')
  assert.ok(bad.text.includes('/push'))
  await host.stop()
})

test('master switch, prompt switch, nudge switch, and maxPerTurn are honoured', async () => {
  const disabled = await hostWith({ enabled: false })
  assert.equal(disabled.sections.length, 0)
  assert.equal(disabled.commands.length, 0)
  assert.equal(disabled.listeners.size, 0)
  await disabled.stop()

  const noPrompt = await hostWith({ prompt: { enabled: false } })
  assert.equal(noPrompt.sections.length, 0)
  const a = createAgent(noPrompt)
  a.turnStart(1)
  a.human('帮我修复登录 bug')
  a.readOnlyTurn('如果你需要，我可以帮你修复。')
  await noPrompt.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  await noPrompt.stop()

  const noNudges = await hostWith({ nudges: { enabled: false } })
  const b = createAgent(noNudges)
  b.turnStart(1)
  b.human('帮我修复登录 bug')
  b.readOnlyTurn('如果你需要，我可以帮你修复。')
  await noNudges.emit('agent/turn-stopping', { agent: b.agent, turn: 1, signal: b.signal.signal })
  assert.equal(b.steered.length, 0)
  assert.equal(noNudges.sections.length, 1)
  await noNudges.stop()

  const one = await hostWith({ nudges: { maxPerTurn: 1 } })
  const c = createAgent(one)
  c.turnStart(1)
  c.human('帮我修复登录 bug')
  c.readOnlyTurn('如果你需要，我可以帮你修复。')
  await one.emit('agent/turn-stopping', { agent: c.agent, turn: 1, signal: c.signal.signal })
  c.admit(c.steered[0])
  c.assistant('需要我帮你修复吗？')
  await one.emit('agent/turn-stopping', { agent: c.agent, turn: 1, signal: c.signal.signal })
  assert.equal(c.steered.length, 1)
  await one.stop()

  const reviewOff = await hostWith({ nudges: { reviewAfterAction: false } })
  const d = createAgent(reviewOff)
  d.turnStart(1)
  d.human('帮我修复登录 bug')
  d.assistant('改好了，应该没问题。', { toolCalls: ['edit'] })
  d.tool('edit')
  d.assistant('改好了，应该没问题。')
  await reviewOff.emit('agent/turn-stopping', { agent: d.agent, turn: 1, signal: d.signal.signal })
  assert.equal(d.steered.length, 0)
  await reviewOff.stop()
})

test('missing optional registries degrade gracefully', async () => {
  const warnings = []
  const effects = []
  const listeners = new Map()
  const ctx = {
    logger: { warn: (message) => warnings.push(String(message)) },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
    },
    on(event, handler) {
      listeners.set(event, handler)
      return () => listeners.delete(event)
    },
    get() {
      return undefined
    },
  }
  apply(ctx, {})
  assert.ok(warnings.some((message) => message.includes('system prompt registry')))
  assert.ok(warnings.some((message) => message.includes('command registry')))
  assert.equal(typeof listeners.get('agent/turn-stopping'), 'function')
  for (const dispose of effects.reverse()) dispose()
  assert.equal(listeners.size, 0)
})

test('max-tokens truncation never steers a reminder, while a normal finish still does', async () => {
  const host = await hostWith()
  const a = createAgent(host, { id: 'truncated' })
  a.turnStart(1)
  a.human('帮我修复登录 bug')
  a.assistant('我来改 auth.ts。', { toolCalls: ['edit'] })
  a.tool('edit')
  a.assistant('改好了，应该没问题。', { finishKind: 'max-tokens' })
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 0)

  const b = createAgent(host, { id: 'normal-finish' })
  b.turnStart(1)
  b.human('帮我修复登录 bug')
  b.assistant('我来改 auth.ts。', { toolCalls: ['edit'] })
  b.tool('edit')
  b.assistant('改好了，应该没问题。', { finishKind: 'stop' })
  await host.emit('agent/turn-stopping', { agent: b.agent, turn: 1, signal: b.signal.signal })
  assert.equal(b.steered.length, 1)
  assert.equal(b.steered[0].source.nudge, 'review')
  await host.stop()
})

test('/push status reports a failed doctrine registration instead of claiming it is active', async () => {
  const commands = []
  const effects = []
  const warnings = []
  const ctx = {
    logger: { warn: (message) => warnings.push(String(message)) },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
    },
    on() {
      return () => {}
    },
    get(name) {
      if (name === 'commands') {
        return {
          register(definition) {
            commands.push(definition)
            return () => {}
          },
        }
      }
      return undefined
    },
  }
  apply(ctx, {})
  assert.ok(warnings.some((message) => message.includes('system prompt registry')))
  const a = createAgent(createHost())
  const status = commands[0].handler({ commandId: 'c', agent: a.agent, rawInput: 'status', attachments: [], signal: a.signal.signal })
  assert.equal(status.kind, 'success')
  assert.ok(status.text.includes('系统提示词：已配置但注册失败'))
  assert.ok(status.text.includes('收尾提醒：已挂载'))
  assert.ok(status.text.includes('已触发提醒：0 次'))
  for (const dispose of effects.reverse()) dispose()
})

test('a completed verified reply with an optional extra offer gets no reminder', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(1)
  a.human('帮我修复登录 bug 并跑测试')
  a.assistant('我来改 auth.ts 并运行测试。', { toolCalls: ['edit', 'pwsh'] })
  a.tool('edit')
  a.tool('pwsh')
  a.assistant('我已经修复了 auth.ts 的过期判断并运行了测试，12 项全部通过。改动是把 > 改成 >=，因为旧判断会漏掉恰好过期的 token；需要回退时执行 git checkout -- auth.ts 即可。如果你需要，我可以帮你运行一组回归测试。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 0)
  await host.stop()
})
