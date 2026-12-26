import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { validateConfig } from '../lib/config.js'

function createHost(options = {}) {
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
      if (name === 'workspaceChanges' && options.workspaceSummaries !== undefined) {
        return {
          summary(sessionId, seq) {
            return options.workspaceSummaries.get(`${sessionId}:${seq}`)
          },
        }
      }
      if (name === 'sessionProjections' && options.projections !== undefined) {
        return {
          snapshot(session, names) {
            return options.projections(session, names)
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
    async emit(event, ...payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(...payload)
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
    tool(name, args) {
      const arguments_ = args === undefined ? '{}' : JSON.stringify(args)
      api.append('tool/call', { turn: 1, step: 1, callId: `call-${events.length}`, name, arguments: arguments_ })
    },
    /** Run a command (a test, a build); the session logs arguments as a JSON string. */
    run(command, extra = {}) {
      api.assistant('我跑一下。', { toolCalls: ['pwsh'] })
      api.tool('pwsh', { description: 'run', command, ...extra })
    },
    /** Edit a file through the editing tools. */
    write(tool, args) {
      api.assistant('我改一下。', { toolCalls: [tool] })
      api.tool(tool, args)
    },
    goal(round, objective, max = 256) {
      api.append('user/message', {
        id: `goal-${events.length}`,
        role: 'user',
        content: [{ type: 'text', text: `<goal_round>\nObjective: ${JSON.stringify(objective)}\nRound: ${round}/${max}\n\nContinue working toward the objective in this same session. Make concrete progress and verify the result.</goal_round>` }],
        source: { kind: 'goal', goalId: 'goal-1', revision: 1, round },
      })
    },
    goalWrapup(objective) {
      api.append('user/message', {
        id: `wrapup-${events.length}`,
        role: 'user',
        content: [{ type: 'text', text: `<goal_complete>\nObjective: ${JSON.stringify(objective)}\nThe goal is marked complete and this autonomous run is ending. Write the closing message to the user now.</goal_complete>` }],
        source: { kind: 'tool-goal', form: 'notice', summary: 'complete' },
      })
    },
    endTurn(turn = 1) {
      api.append('turn/end', { turn, reason: { kind: 'completed' } })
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
    inbox: { nextStep: [], nextTurn: [] },
    model: { current: () => selection },
    session: {
      id,
      header: options.header ?? { version: 4, id, createdAt: 0, isSeeded: false },
      append: api.append,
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
  assert.ok(first.content[0].text.includes('你刚才停在了说明而不是交付上'), 'an offer is described as the hand-back it is')
  assert.ok(first.content[0].text.includes('检测到的信号：停在征求同意或"我可以帮你"上，而不是直接动手；只做了测试、调查或分析'))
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
  assert.ok(second.content[0].text.includes('没有检测到任何工具调用'))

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

// ---- requests to change something: measuring is not delivering ----------------------

const OBJECTIVE = '既然你跑通了这个项目，那就继续真正“base 失败后修复并成功”的对照，看看是否能够做到 harness2 让模型 benchmark 提升的效果，你拥有修改这个项目代码的权限，核心目标是让模型表现的更好'
const REPORT = 'Round 8 我在更难的一批 IFEval prompt 上找到了真正的 base 失败，但 Harness2 的修复效果仍然只是弱信号。前 20 个里 18/20 通过，后 38 个里 36/38 通过；ifeval-181 是真正的失败，ifeval-3369 本身无解。Goal 保持 active；下一轮要么继续找更硬的任务，要么如实收束。'

test('a fix request answered with tests and analysis gets one reminder, and a real edit ends it', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(1)
  a.human('修复登录 bug，改完跑一下测试')
  a.run('npm test')
  a.run('pytest -q > out.log')
  a.assistant('测试跑完了。根因是 auth.ts 里过期判断用了 > 而不是 >=，所以恰好过期的 token 会被放行。')

  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  const first = a.steered[0]
  assert.equal(first.source.nudge, 'act')
  assert.equal(first.source.stage, 1)
  assert.ok(first.content[0].text.includes('这一轮停在了测试、调查和分析上'))
  assert.ok(first.content[0].text.includes('运行命令或测试 2 次'))
  assert.ok(first.content[0].text.includes('只做了测试、调查或记录，没有改动源代码、配置或任务要交付的文件'))
  assert.ok(first.source.summary.includes('只测试/分析、未落地改动'))

  // The reminder lands; the model edits the code and reports a verified fix.
  a.admit(first)
  a.write('edit', { file_path: 'src/auth.ts', old_string: '>', new_string: '>=' })
  a.assistant('我修复了 auth.ts 的过期判断并重新运行 npm test，12 项全部通过。改动是把 > 改成 >=；回退可执行 git checkout -- src/auth.ts。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  await host.stop()
})

test('tests or notes written around a fix do not count as the fix', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(1)
  a.human('修复登录 bug')
  a.write('write', { file_path: 'tests/auth.test.ts', content: 'test' })
  a.write('edit', { file_path: 'docs/progress.md', old_string: 'a', new_string: 'b' })
  a.assistant('补了一个复现测试并记录了根因：过期判断用了 >，所以恰好过期的 token 会被放行，修复方案是改成 >=。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  assert.ok(a.steered[0].content[0].text.includes('修改文件 2 次（测试或基准 1、文档或笔记 1）'))
  await host.stop()
})

test('after a stall reminder, a plain explanation ends the loop without a second reminder', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(1)
  a.human('修复登录 bug')
  a.run('npm test')
  a.assistant('测试跑完了，根因是 auth.ts 里过期判断用了 > 而不是 >=，恰好过期的 token 会被放行。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  a.admit(a.steered[0])
  a.assistant('这个修复需要你先决定是否兼容旧客户端：兼容就只改判断条件，不兼容就顺带删掉旧分支。我建议只改判断条件，改动最小。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  await host.stop()
})

test('work done without file edits is left alone when the reply claims it', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(1)
  a.human('插件目录搬家了，帮我重新安装')
  a.assistant('我来重新安装。', { toolCalls: ['plugin_manager'] })
  a.tool('plugin_manager', { action: 'install', target: 'E:/agent/dsh-plugin-push' })
  a.assistant('两个插件已从新位置重新安装完成，profile 的依赖、链接和 lockfile 都已指向新路径；测试全部通过，无需重启。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 0)
  await host.stop()
})

// ---- goal rounds ---------------------------------------------------------------------

test('a goal round that only measured is pushed to change the project, and the reminder carries the objective', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(8)
  a.goal(8, OBJECTIVE)
  a.run('python bench.py baseline tasks/ifeval-181')
  a.run('python bench.py evaluate tasks/ifeval-181 --harness-dir harnesses/ifeval-181-agg1')
  a.write('edit', { file_path: 'docs/harness2-goal-progress.md', old_string: 'x', new_string: 'y' })
  a.assistant(REPORT)

  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 8, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  const nudge = a.steered[0]
  assert.equal(nudge.source.kind, 'push')
  assert.equal(nudge.source.nudge, 'act')
  const text = nudge.content[0].text
  assert.ok(text.includes('[Push 提醒 1/2]'))
  assert.ok(text.includes('修改文件 1 次（文档或笔记 1）'))
  assert.ok(text.includes(`当前目标（第 8/256 轮）：${OBJECTIVE}`))
  assert.ok(text.includes('改项目代码、配置或规则本身，而不是只增加测试、基准或更新进度文档'))
  assert.ok(!text.includes('连续'), 'the first round seen has no streak to report')
  assert.ok(nudge.source.summary.includes('把工作推到下一轮'))

  // The reminder lands; the model now changes project code and the turn closes on its own.
  a.admit(nudge)
  a.write('edit', { file_path: 'harness2_dsh/adapter.py', old_string: 'a', new_string: 'b' })
  a.assistant('已把验收规则写进项目代码 adapter.py 并提交，复测 ifeval-181 通过，回退用 git revert 即可。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 8, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  await host.stop()
})

test('a goal round that changed project code, and the goal wrap-up, are left alone', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(2)
  a.goal(2, OBJECTIVE)
  a.run('npm test')
  a.write('apply_patch', { input: '*** Begin Patch\n*** Update File: src/a.py\n@@\n-a\n+b\n*** End Patch' })
  a.assistant('对照实验跑完了：base 通过 3/4，agg1 通过 4/4，差距不显著；我已把新的验收规则写进 src/a.py 并复测通过。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 2, signal: a.signal.signal })
  assert.equal(a.steered.length, 0)

  // The closing message of a finished goal must not be pushed back to work.
  const b = createAgent(host, { id: 'wrapup' })
  b.turnStart(15)
  b.goal(10, OBJECTIVE)
  b.run('get the goal state')
  b.goalWrapup(OBJECTIVE)
  b.assistant('## 最终结果 这次调研已经结束，核心结论是自动生成的方案没有表现出稳定提升。')
  await host.emit('agent/turn-stopping', { agent: b.agent, turn: 15, signal: b.signal.signal })
  assert.equal(b.steered.length, 0)
  await host.stop()
})

test('earlier rounds without a delivered change are counted and reported as a streak', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  // Two finished goal rounds that only added benchmarks and notes.
  for (const turn of [6, 7]) {
    a.turnStart(turn)
    a.goal(turn - 5, OBJECTIVE)
    a.run('python bench.py baseline tasks/csv-normalizer')
    a.write('write', { file_path: 'harness2-bench/tasks/jsonl-rollup/grader.py', content: 'x' })
    a.assistant(`Round ${turn - 5} 的对照实验已完成，默认 base harness 运行了 3 次全部通过。`)
    a.endTurn(turn)
  }
  a.turnStart(8)
  a.goal(3, OBJECTIVE)
  a.run('python bench.py baseline tasks/ifeval-181')
  a.assistant(REPORT)
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 8, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  assert.ok(a.steered[0].content[0].text.includes('连同本轮，已经连续 3 轮没有落地代码改动'))

  const status = host.commands[0].handler({ commandId: 'c', agent: a.agent, rawInput: 'status', attachments: [], signal: a.signal.signal })
  assert.ok(status.text.includes('目标轮次：第 3/256 轮；此前连续 2 轮未落地代码改动'))
  await host.stop()
})

test('a person steering inside a goal round is still pushed by the objective', async () => {
  const host = await hostWith()
  const a = createAgent(host)
  a.turnStart(14)
  a.goal(9, OBJECTIVE)
  a.run('python bench.py baseline tasks/ifeval-181')
  a.human('测试中出现的问题你要记得解决，让模型能力得到提升')
  a.run('python bench.py evaluate tasks/ifeval-181')
  a.write('write', { file_path: 'harness2-bench/harnesses/deepseek-flash-verify-base/AGENTS.md', content: 'x' })
  a.assistant('扩大样本后 base 通过 12/13、agg1 通过 9/9，差距不显著；结果和判定都已记入进度文档，没有改动项目代码。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 14, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  assert.ok(a.steered[0].content[0].text.includes(`当前目标（第 9/256 轮）：${OBJECTIVE}`))
  await host.stop()
})

test('goalRounds can be switched off, and a research objective is not pushed to change code', async () => {
  const off = await hostWith({ nudges: { goalRounds: false } })
  const a = createAgent(off)
  a.turnStart(8)
  a.goal(8, OBJECTIVE)
  a.run('python bench.py baseline tasks/ifeval-181')
  a.assistant(REPORT)
  await off.emit('agent/turn-stopping', { agent: a.agent, turn: 8, signal: a.signal.signal })
  assert.equal(a.steered.length, 0)
  await off.stop()

  const host = await hostWith()
  const b = createAgent(host, { id: 'research' })
  b.turnStart(3)
  b.goal(3, '调研主流 agent 框架的评测方法，并整理成一份中文报告')
  b.run('curl example.org')
  b.write('write', { file_path: 'docs/report.md', content: 'x' })
  b.assistant('已完成第三部分的调研并写进 docs/report.md，覆盖了三个框架的评测方法，下一轮继续看剩下的框架。')
  await host.emit('agent/turn-stopping', { agent: b.agent, turn: 3, signal: b.signal.signal })
  assert.equal(b.steered.length, 0)
  await host.stop()
})

// ---- real host integration: workspace-changes runs before the reattached push hook ----

async function workspaceHost(config = {}) {
  const workspaceSummaries = new Map()
  const filesByTurn = new Map()
  const host = createHost({ workspaceSummaries })
  apply(host.ctx, validateConfig(config).value)
  // Observed real load order: push's listener is registered before
  // workspace-changes. The plugin reattaches on the first turn/start.
  host.listeners.get('agent/turn-stopping').push(async ({ agent, turn }) => {
    const files = filesByTurn.get(`${agent.id}:${turn}`) ?? []
    if (files.length === 0) return
    const event = agent.session.append('workspace/changes', { turn })
    workspaceSummaries.set(`${agent.session.id}:${event.seq}`, {
      turn, cwd: 'E:/project', files, total: files.length,
      added: files.reduce((sum, file) => sum + file.added, 0),
      deleted: files.reduce((sum, file) => sum + file.deleted, 0),
    })
  })
  return { host, filesByTurn }
}

test('a shell-only source fix recorded only by workspace-changes is not nudged as analysis-only', async () => {
  const { host, filesByTurn } = await workspaceHost()
  const a = createAgent(host)
  a.turnStart(1)
  await host.emit('session/event', a.agent.session, a.events[0])
  assert.equal(host.listeners.get('agent/turn-stopping').length, 2, 'push moved after workspace-changes')

  a.human('修复登录 bug')
  a.run('python scripts/patch_auth.py')
  a.assistant('补丁脚本已经执行完，回归 12 项全部通过；回退用 git checkout。')
  filesByTurn.set('session-1:1', [{ path: 'src/auth.ts', added: 4, deleted: 1 }])
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 0, 'the git snapshot proves a source file changed even though only pwsh ran')
  const status = host.commands[0].handler({ commandId: 'c', agent: a.agent, rawInput: 'status', attachments: [], signal: a.signal.signal })
  assert.ok(status.text.includes('工作区摘要：已接入，本轮 1 个文件'))
  await host.stop()
})

test('a shell-only test and note dump is still not delivery, and a later shell fix ends the reminder', async () => {
  const { host, filesByTurn } = await workspaceHost()
  const a = createAgent(host)
  a.turnStart(1)
  await host.emit('session/event', a.agent.session, a.events[0])
  a.human('修复登录 bug')
  a.run('python scripts/probe.py > tests/auth.test.ts')
  a.run('python scripts/note.py > docs/progress.md')
  a.assistant('复现脚本和进度记录已经生成，根因是过期判断用了 >。')
  filesByTurn.set('session-1:1', [
    { path: 'tests/auth.test.ts', added: 30, deleted: 0 },
    { path: 'docs/progress.md', added: 4, deleted: 0 },
  ])
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  assert.equal(a.steered[0].source.nudge, 'act')
  assert.ok(a.steered[0].content[0].text.includes('修改文件 2 次（测试或基准 1、文档或笔记 1）'))
  const status = host.commands[0].handler({ commandId: 'c', agent: a.agent, rawInput: 'status', attachments: [], signal: a.signal.signal })
  assert.ok(status.text.includes('工作区摘要：已接入，本轮 2 个文件'))

  a.admit(a.steered[0])
  a.run('python scripts/patch_auth.py')
  a.assistant('补丁脚本执行完，测试 12 项全部通过，改动是过期判断改成 >=；回退用 git checkout -- src/auth.ts。')
  filesByTurn.set('session-1:1', [
    { path: 'tests/auth.test.ts', added: 30, deleted: 0 },
    { path: 'docs/progress.md', added: 4, deleted: 0 },
    { path: 'src/auth.ts', added: 2, deleted: 1 },
  ])
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1, 'the later shell patch is real delivery and ends the loop')
  await host.stop()
})

test('a code goal that only writes a markdown report through the shell still stalls', async () => {
  const { host, filesByTurn } = await workspaceHost()
  const a = createAgent(host, { id: 'report-only' })
  a.turnStart(4)
  await host.emit('session/event', a.agent.session, a.events[0])
  a.goal(4, OBJECTIVE)
  a.run('python scripts/write_report.py docs/report.md')
  a.assistant(QA_REPORT)
  filesByTurn.set('report-only:4', [{ path: 'docs/report.md', added: 50, deleted: 0 }])
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 4, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  assert.equal(a.steered[0].source.nudge, 'act')
  assert.ok(a.steered[0].content[0].text.includes('文档或笔记 1'))
  await host.stop()
})

test('/push status reports when no workspace summary has been observed or the switch is off', async () => {
  const { host } = await workspaceHost()
  const a = createAgent(host)
  a.turnStart(1)
  await host.emit('session/event', a.agent.session, a.events[0])
  const status = (agent) => host.commands[0].handler({ commandId: 'c', agent, rawInput: 'status', attachments: [], signal: new AbortController().signal }).text
  assert.ok(status(a.agent).includes('工作区摘要：未观察到'))
  await host.stop()

  const { host: off, filesByTurn } = await workspaceHost({ nudges: { workspaceChanges: false } })
  const b = createAgent(off)
  b.turnStart(1)
  await off.emit('session/event', b.agent.session, b.events[0])
  b.human('修复登录 bug')
  b.run('python scripts/patch_auth.py')
  b.assistant('补丁脚本已经执行完，回归 12 项全部通过；回退用 git checkout。')
  filesByTurn.set('session-1:1', [{ path: 'src/auth.ts', added: 4, deleted: 1 }])
  await off.emit('agent/turn-stopping', { agent: b.agent, turn: 1, signal: b.signal.signal })
  assert.equal(b.steered.length, 1, 'with the workspace summary switched off, only the shell run is visible')
  assert.equal(b.steered[0].source.nudge, 'act')
  const offStatus = off.commands[0].handler({ commandId: 'c', agent: b.agent, rawInput: 'status', attachments: [], signal: b.signal.signal }).text
  assert.ok(offStatus.includes('工作区摘要：已关闭'))
  assert.equal(offStatus.includes('已接入'), false)
  await off.stop()
})

test('a git pull that imports source files does not hide a tested-but-unchanged round', async () => {
  const { host, filesByTurn } = await workspaceHost()
  const a = createAgent(host, { id: 'pulled' })
  a.turnStart(1)
  await host.emit('session/event', a.agent.session, a.events[0])
  a.human('修复登录 bug')
  a.run('git pull --ff-only')
  a.run('node --test')
  a.assistant('拉取完了，现有测试跑过一遍；根因是过期判断用了 >，这次只做了检查。')
  filesByTurn.set('pulled:1', [
    { path: 'src/auth.ts', added: 120, deleted: 80 },
    { path: 'vendor/lib.py', added: 500, deleted: 0 },
  ])
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  assert.equal(a.steered[0].source.nudge, 'act')
  assert.ok(a.steered[0].content[0].text.includes('只做了测试、调查或记录'))
  assert.equal(a.steered[0].content[0].text.includes('源码/配置'), false)
  const statusText = host.commands[0].handler({ commandId: 'c', agent: a.agent, rawInput: 'status', attachments: [], signal: a.signal.signal }).text
  assert.ok(statusText.includes('工作区摘要：已接入，本轮 2 个文件（含 git/解压导入的变更，不计交付）'))
  await host.stop()
})

test('only one Push turn-stopping listener exists across turns, sessions, and plugin reloads', async () => {
  const host = createHost()
  apply(host.ctx, validateConfig({}).value)
  const stopping = () => host.listeners.get('agent/turn-stopping') ?? []
  const addSentinel = () => {
    const sentinel = () => {}
    host.ctx.effect(() => {
      stopping().push(sentinel)
      return () => {
        const list = stopping()
        const index = list.indexOf(sentinel)
        if (index >= 0) list.splice(index, 1)
      }
    })
    return sentinel
  }
  assert.equal(stopping().length, 1)
  const initial = stopping()[0]
  let sentinel = addSentinel()
  assert.deepEqual(stopping(), [initial, sentinel])

  const a = createAgent(host, { id: 'multi-a' })
  const b = createAgent(host, { id: 'multi-b' })
  a.turnStart(1)
  await host.emit('session/event', a.agent.session, { type: 'turn/start', data: { turn: 1 } })
  assert.deepEqual(stopping(), [sentinel, initial], 'the first turn moves the one Push listener after the sentinel')

  for (const agent of [a, b, a, b]) {
    agent.turnStart(agent === a ? a.events.filter((event) => event.type === 'turn/start').length : b.events.filter((event) => event.type === 'turn/start').length)
    await host.emit('session/event', agent.agent.session, { type: 'turn/start', data: { turn: 1 } })
    assert.deepEqual(stopping(), [sentinel, initial], 'later turns and other sessions never register another listener')
  }

  // The single remaining listener actually fires once.
  const live = createAgent(host, { id: 'single-fire' })
  live.turnStart(1)
  live.human('帮我修复登录 bug')
  live.readOnlyTurn('如果你需要，我可以帮你修复登录文件。')
  await host.emit('agent/turn-stopping', { agent: live.agent, turn: 1, signal: live.signal.signal })
  assert.equal(live.steered.length, 1)

  await host.stop()
  assert.equal(stopping().length, 0)
  for (let reload = 0; reload < 2; reload += 1) {
    apply(host.ctx, validateConfig({}).value)
    assert.equal(stopping().length, 1, `reload ${reload + 1}`)
    const reloaded = stopping()[0]
    sentinel = addSentinel()
    await host.emit('session/event', a.agent.session, { type: 'turn/start', data: { turn: 10 + reload } })
    assert.deepEqual(stopping(), [sentinel, reloaded], `first turn after reload ${reload + 1}`)
    await host.emit('session/event', b.agent.session, { type: 'turn/start', data: { turn: 10 + reload } })
    assert.deepEqual(stopping(), [sentinel, reloaded], `second session after reload ${reload + 1}`)
    await host.stop()
    assert.equal(stopping().length, 0)
  }
})

const QA_REPORT = 'Round 4 完成了 IFEval 的对照分析，base 通过 3/4，剩余失败用例尚未修复。结果已写入报告，下一轮我再继续找任务。'

test('without a workspace summary (non-git, subagent, or old host), shell-only turns keep 1.1 behaviour', async () => {
  const host = await hostWith()
  const a = createAgent(host, { id: 'fallback-unclaimed' })
  a.turnStart(1)
  a.human('修复登录 bug')
  a.run('python scripts/patch_auth.py')
  a.assistant('脚本跑完了，当前进程里看到的新逻辑还没经过额外验证，具体结果看日志输出。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  assert.equal(a.steered[0].source.nudge, 'act')
  assert.ok(a.steered[0].content[0].text.includes('只做了测试、调查或记录'))

  const b = createAgent(host, { id: 'fallback-claimed' })
  b.turnStart(1)
  b.human('修复登录 bug')
  b.run('python scripts/patch_auth.py')
  b.assistant('我修复了登录过期判断，把 > 改成 >=，并重新运行了 12 项测试全部通过；回退用 git checkout -- src/auth.ts。')
  await host.emit('agent/turn-stopping', { agent: b.agent, turn: 1, signal: b.signal.signal })
  assert.equal(b.steered.length, 0, 'the 1.1 completion-claim fallback still applies')
  await host.stop()
})

test('Push yields when Progress Nudge or continue-on-limit already queued a continuation', async () => {
  for (const slot of ['nextStep', 'nextTurn']) {
    const host = await hostWith()
    const a = createAgent(host, { id: `queued-${slot}` })
    a.turnStart(1)
    a.human('帮我修复登录 bug')
    a.readOnlyTurn('如果你需要，我可以帮你修复登录文件。')
    host.listeners.get('agent/turn-stopping').unshift(({ agent }) => {
      agent.inbox[slot].push({ role: 'user', content: [{ type: 'text', text: '继续完成任务' }], source: { kind: slot === 'nextStep' ? 'progress-nudge' : 'dsh-continue-on-limit-host' } })
    })
    await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
    assert.equal(a.steered.length, 0, `${slot}: Push must not stack a second steer`)
    assert.equal(a.agent.inbox[slot].length, 1)
    await host.stop()
  }
})

test('stall reminders include unfinished todos from the Host projection', async () => {
  const host = createHost({
    projections: () => ({
      values: {
        todos: [
          { status: 'in_progress', content: '给困难样本补充误报回归' },
          { status: 'pending', content: '重跑评分并记录前后对比' },
          { status: 'completed', content: '已经完成的旧待办' },
        ],
      },
    }),
  })
  apply(host.ctx, validateConfig({}).value)
  const a = createAgent(host, { id: 'todos' })
  a.turnStart(1)
  a.human('提高这个规则分类器在困难样本上的准确率，并给出前后对比')
  a.run('python eval.py --split hard')
  a.write('write', { file_path: 'reports/baseline.md', content: '# baseline' })
  a.assistant('基线评测和报告已经完成，代码还没有改动。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  const text = a.steered[0].content[0].text
  assert.ok(text.includes('未完成待办（从中挑一项现在就能推进的立即动手）：'))
  assert.ok(text.includes('- [进行中] 给困难样本补充误报回归'))
  assert.ok(text.includes('- [待开始] 重跑评分并记录前后对比'))
  assert.equal(text.includes('已经完成的旧待办'), false)
  await host.stop()
})

test('the final reminder quotes the original stall reply and the repeated wording', async () => {
  const host = await hostWith()
  const a = createAgent(host, { id: 'quoted' })
  a.turnStart(1)
  a.human('修复登录 bug')
  a.run('npm test')
  a.assistant('测试跑完了，根因是过期判断用了 >。先记录结果，下一轮我再继续修复。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 1)
  assert.ok(a.steered[0].content[0].text.includes('你刚才的收尾原话（节选）：测试跑完了，根因是过期判断用了 >'))

  a.admit(a.steered[0])
  a.run('npm test -- --grep expired')
  a.assistant('又跑了一轮测试，问题还没有解决，下一轮我再继续修复。')
  await host.emit('agent/turn-stopping', { agent: a.agent, turn: 1, signal: a.signal.signal })
  assert.equal(a.steered.length, 2)
  const second = a.steered[1].content[0].text
  assert.equal(a.steered[1].source.stage, 2)
  assert.ok(second.includes('你上次被提醒前的收尾原话（节选）：测试跑完了，根因是过期判断用了 >'))
  assert.ok(second.includes('这一次你仍然只说：又跑了一轮测试，问题还没有解决'))
  assert.ok(second.includes('不要只换一种说法'))
  await host.stop()
})
