/**
 * dsh-plugin-push — an action-and-quality nudger for flash-model agents.
 *
 * Two layers cooperate:
 *
 * - **Doctrine**: a system-prompt section for matching models states the
 *   working standard — act on the request instead of handing a plan back,
 *   treat testing and analysis as steps rather than delivery, choose and
 *   execute the recommended approach for vague instructions, back up and keep
 *   a rollback path, verify before claiming done, explain reasons in plain
 *   language, look for hidden risks, and record reusable lessons.
 * - **Nudges**: at the `agent/turn-stopping` checkpoint, after the model has
 *   finished its reply but before the turn closes, the plugin folds the
 *   session log for the open turn. When the reply only offers a plan/asks for
 *   permission, hands steps to the user, promises to act without doing it,
 *   stops after only testing and investigating on a request to change
 *   something, or (after real work) is terse/hedged/unfinished, the plugin
 *   steers one reminder message back into the same turn. The model then gets
 *   one more step to act, verify, and explain. `nudges.maxPerTurn` bounds the
 *   loop.
 *
 * Instructions are read wherever they enter the log: typed by a person, or
 * delivered as an automatic `/goal` round. Goal rounds get the same reminders,
 * because an agent left to run on its own can spend many rounds measuring
 * without changing anything.
 *
 * The plugin registers no model tools and writes no files itself: it only
 * contributes a prompt section, a turn-stopping listener, and the optional
 * human command `/push [status|on|off|quiet]`.
 */

import { validateConfig, Config } from './lib/config.js'
import { doctrineText, DOCTRINE_SECTION } from './lib/doctrine.js'
import { compileModelFilter } from './lib/model-filter.js'
import { initTracker, applyEvent } from './lib/tracker.js'
import { decide } from './lib/decide.js'
import { buildNudge, resolveNudgeLocale, signalSummary } from './lib/nudges.js'
import { createPushMessage } from './lib/push-message.js'

/** The Cordis row validates this plugin's config through this Standard Schema. */
export { Config }

/**
 * No hard service dependency: the prompt registry and commands registry are
 * read optionally, and turn-stopping is a core Agent event. This keeps the
 * nudge layer available even in slim profiles without a command registry.
 */
export const inject = []

/** Best-effort diagnostic sink; diagnostics must never break a turn. */
function makeWarn(ctx) {
  return (message) => {
    try {
      if (typeof ctx?.logger?.warn === 'function') ctx.logger.warn(message)
      else console.warn(`[push] ${message}`)
    } catch {
      // Ignore diagnostics failures.
    }
  }
}

/** Read the model selection an Agent will use for its next step. */
function currentSelection(agent) {
  try {
    const fromModel = agent?.model?.current?.()
    if (fromModel !== undefined && fromModel !== null) return fromModel
  } catch {
    // Fall through to live options.
  }
  const options = agent?.options
  if (options && typeof options.model === 'string') return { provider: options.provider, model: options.model }
  return undefined
}

/** Whether this Agent is a subagent child session. */
function isSubagent(agent) {
  const header = agent?.session?.header
  if (header === null || typeof header !== 'object') return false
  if (header.origin === 'subagent') return true
  return typeof header.delegationDepth === 'number' && header.delegationDepth > 0
}

/**
 * Plugin entry point.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} rawConfig
 */
export function apply(ctx, rawConfig) {
  const warn = makeWarn(ctx)
  const parsed = validateConfig(rawConfig ?? {})
  if (parsed.issues !== undefined) {
    warn(`push: invalid config: ${parsed.issues.map((issue) => `${issue.path?.join('.') ?? ''} ${issue.message}`.trim()).join('; ')}`)
    return
  }
  const config = parsed.value
  if (!config.enabled) return

  const matchesModel = compileModelFilter(config.models)
  /** Agent ids with everything paused for this process through `/push off`. */
  const paused = new Set()
  /** Agent ids keeping only the doctrine (no turn reminders) through `/push quiet`. */
  const quiet = new Set()
  /** Incremental log reader per agent: { cursor, tracker }. Derived cache only. */
  const trackers = new Map()
  /** Per-agent process-local reminder counters for `/push status`. */
  const stats = new Map()
  let promptRegistered = false
  let listenerAttached = false
  /** Disposer of the current turn-stopping listener; reattached after startup to run last. */
  let stopListenerOff = null
  let stopListenerMoved = false

  // ---- Layer 1: always-on doctrine for matching models -------------------
  const systemPrompt = ctx.get('systemPrompt')
  if (config.prompt.enabled) {
    if (typeof systemPrompt?.section === 'function') {
      ctx.effect(() => {
        const off = systemPrompt.section({
          name: DOCTRINE_SECTION,
          order: 720,
          interpolate: false,
          text: (assembly) => {
            const agent = assembly?.agent
            if (agent !== undefined && paused.has(agent.id)) return ''
            if (agent !== undefined && !config.includeSubagents && isSubagent(agent)) return ''
            const selection = assembly?.modelSelection ?? (agent === undefined ? undefined : currentSelection(agent))
            if (!matchesModel(selection)) return ''
            return doctrineText({ language: config.prompt.language, extra: config.prompt.extra })
          },
        })
        promptRegistered = true
        return off
      })
    } else {
      warn('push: the system prompt registry is unavailable; the Push doctrine was not registered')
    }
  }

  /** Read new session events and fold them into this agent's tracker. */
  const readTracker = async (agent) => {
    const id = agent.id
    const previous = trackers.get(id) ?? { cursor: 0, tracker: initTracker({ subagent: isSubagent(agent) }) }
    let events = []
    if (typeof agent.session?.readEvents === 'function') {
      events = await agent.session.readEvents(previous.cursor)
    } else if (typeof agent.session?.snapshotEvents === 'function') {
      events = agent.session.snapshotEvents(previous.cursor)
    }
    let tracker = previous.tracker
    let cursor = previous.cursor
    const workspaceChanges = ctx.get('workspaceChanges')
    const sessionId = agent.session?.id
    for (const event of events ?? []) {
      let applied = event
      if (config.nudges.workspaceChanges !== false && event?.type === 'workspace/changes' && typeof workspaceChanges?.summary === 'function' && typeof sessionId === 'string' && typeof event.seq === 'number') {
        try {
          const summary = workspaceChanges.summary(sessionId, event.seq)
          if (summary !== undefined && summary !== null) applied = { ...event, data: { ...event.data, summary } }
        } catch {
          // The summary is optional ground truth; fall back to tool-call accounting.
        }
      }
      tracker = applyEvent(tracker, applied)
      if (typeof event?.seq === 'number' && event.seq >= cursor) cursor = event.seq + 1
    }
    const next = { cursor, tracker }
    trackers.set(id, next)
    return next
  }

  /**
   * Another continuation plugin may already have queued work during this same
   * turn-stopping dispatch (Progress Nudge after a report-only step,
   * continue-on-limit steering after a masked token ceiling, a supervisor
   * follow-up, or similar). Steering again would stack two reminders into the
   * next step, so Push yields to the message already in the inbox.
   */
  const hasPendingContinuation = (agent) => {
    const inbox = agent?.inbox
    if (inbox === null || typeof inbox !== 'object') return false
    const pending = (value) => (Array.isArray(value) ? value.length > 0 : Number.isFinite(value?.length) && value.length > 0)
    return pending(inbox.nextStep) || pending(inbox.nextTurn)
  }

  /** Read unfinished todos from the Host projection; optional when the service is absent. */
  const readPendingTodos = (agent) => {
    const projections = ctx.get('sessionProjections')
    if (projections === undefined || projections === null || typeof projections.snapshot !== 'function') return []
    try {
      const snapshot = projections.snapshot(agent.session, ['todos'])
      const todos = snapshot?.values?.todos
      if (!Array.isArray(todos)) return []
      return todos
        .filter((item) => item !== null && typeof item === 'object' && item.status !== 'completed')
        .map((item) => ({
          status: typeof item.status === 'string' ? item.status : 'pending',
          content: typeof item.content === 'string' ? item.content.trim() : '',
        }))
        .filter((item) => item.content.length > 0)
    } catch {
      return []
    }
  }

  // ---- Layer 2: steer a reminder at the turn-stopping checkpoint ---------
  const onTurnStopping = async (payload) => {
    try {
      if (!config.nudges.enabled || config.nudges.maxPerTurn <= 0) return
      const agent = payload?.agent
      const turn = payload?.turn
      const signal = payload?.signal
      if (agent === undefined || agent === null || typeof agent.id !== 'string' || !Number.isInteger(turn)) return
      if (signal?.aborted === true) return
      if (paused.has(agent.id) || quiet.has(agent.id)) return
      if (!config.includeSubagents && isSubagent(agent)) return
      if (!matchesModel(currentSelection(agent))) return
      if (hasPendingContinuation(agent)) return

      const state = await readTracker(agent)
      if (signal?.aborted === true) return
      const verdict = decide(state.tracker, turn, config.nudges)
      if (verdict === null) return

      const locale = resolveNudgeLocale(config.nudges.locale, state.tracker.humanText)
      const pendingTodos = readPendingTodos(agent)
      const reminderTracker = pendingTodos.length > 0 ? { ...state.tracker, pendingTodos } : state.tracker
      const built = buildNudge({
        kind: verdict.kind,
        stage: verdict.stage,
        max: config.nudges.maxPerTurn,
        tracker: reminderTracker,
        locale,
        signals: verdict.signals,
      })
      const message = createPushMessage(built.text, { summary: built.summary, kind: verdict.kind, stage: verdict.stage })
      if (signal?.aborted === true) return
      agent.steer(message)
      const previous = stats.get(agent.id) ?? { reminded: 0, lastKind: null, lastSignals: [], lastStage: 0 }
      stats.set(agent.id, {
        reminded: previous.reminded + 1,
        lastKind: verdict.kind,
        lastSignals: [...verdict.signals],
        lastStage: verdict.stage,
      })
    } catch (error) {
      // A reminder is advisory: never fail or abort a turn because of it.
      warn(`push: could not evaluate a turn reminder: ${String(error?.message ?? error)}`)
    }
  }

  /**
   * The workspace-changes plugin records the turn-end summary inside the same
   * `agent/turn-stopping` dispatch. When this plugin's listener was registered
   * earlier it runs before that summary exists, so on the first turn we move
   * our listener to the end of the hook list. From then on the decision sees
   * files changed by shell commands as well as by editing tools.
   */
  const onSessionEvent = (session, event) => {
    if (event?.type !== 'turn/start' || stopListenerMoved) return
    stopListenerMoved = true
    try {
      if (typeof stopListenerOff === 'function') stopListenerOff()
      stopListenerOff = null
      stopListenerOff = ctx.on('agent/turn-stopping', onTurnStopping)
      listenerAttached = true
    } catch (error) {
      listenerAttached = typeof stopListenerOff === 'function'
      warn(`push: could not reattach the turn-stopping listener: ${String(error?.message ?? error)}`)
    }
  }

  // ---- Optional human command: /push [status|on|off|quiet] ---------------
  const commands = ctx.get('commands')
  const commandText = (zh, en) => (config.prompt.language === 'zh' ? zh : en)
  const describeStatus = (agent) => {
    const id = agent.id
    const selection = currentSelection(agent)
    const matched = matchesModel(selection)
    const model = typeof selection?.model === 'string' ? selection.model : commandText('未知', 'unknown')
    const mode = paused.has(id) ? 'paused' : quiet.has(id) ? 'quiet' : 'active'
    const promptState = config.prompt.enabled ? (promptRegistered ? 'on' : 'failed') : 'off'
    const nudgesOff = !config.nudges.enabled || config.nudges.maxPerTurn <= 0
    const nudgeState = nudgesOff ? 'off' : listenerAttached ? 'on' : 'failed'
    const own = stats.get(id)
    const tracker = trackers.get(id)?.tracker
    const goalLine = (locale) => {
      if (tracker?.turnIsGoal !== true) return ''
      const label = tracker.goalMaxRounds > 0 ? `${tracker.goalRound}/${tracker.goalMaxRounds}` : String(tracker.goalRound)
      return locale === 'en'
        ? `Goal round ${label}; ${tracker.stalledGoalRounds} earlier round${tracker.stalledGoalRounds === 1 ? '' : 's'} in a row without a delivered change`
        : `目标轮次：第 ${label} 轮；此前连续 ${tracker.stalledGoalRounds} 轮未落地代码改动`
    }
    const workspaceLine = (locale) => {
      if (config.nudges.workspaceChanges === false || !config.nudges.enabled || config.nudges.maxPerTurn <= 0) {
        return locale === 'en' ? 'Workspace summary: off (nudges.workspaceChanges: false)' : '工作区摘要：已关闭（nudges.workspaceChanges: false）'
      }
      if (tracker?.workspaceSummaryEverSeen === true) {
        const files = Number.isFinite(tracker.workspaceSummaryFiles) ? tracker.workspaceSummaryFiles : 0
        if (locale === 'en') {
          return `Workspace summary: connected, ${files} file${files === 1 ? '' : 's'} this turn${tracker.workspaceExternalChanges === true ? ' (external git/archive changes ignored)' : ''}`
        }
        return `工作区摘要：已接入，本轮 ${files} 个文件${tracker.workspaceExternalChanges === true ? '（含 git/解压导入的变更，不计交付）' : ''}`
      }
      return locale === 'en' ? 'Workspace summary: not observed' : '工作区摘要：未观察到'
    }
    const lastLine = (locale) => {
      if (own === undefined || own.reminded === 0) {
        return locale === 'en' ? 'Reminders steered this session: 0 (this process)' : '本会话已触发提醒：0 次（本进程内）'
      }
      const kind = own.lastKind === 'review'
        ? (locale === 'en' ? 'final-check reminder' : '终检提醒')
        : (locale === 'en' ? 'action reminder' : '行动提醒')
      const causes = signalSummary(own.lastSignals, locale)
      if (locale === 'en') return `Reminders steered this session: ${own.reminded}; last: ${kind} ${own.lastStage}/${config.nudges.maxPerTurn}${causes ? ` (${causes})` : ''}`
      return `本会话已触发提醒：${own.reminded} 次；最近一次：${kind} 第 ${own.lastStage}/${config.nudges.maxPerTurn} 次${causes ? `（${causes}）` : ''}`
    }
    if (config.prompt.language === 'zh') {
      const modeLabel = mode === 'paused'
        ? '已暂停（/push on 恢复）'
        : mode === 'quiet'
          ? '安静模式：只保留准则，提醒已暂停（/push on 恢复）'
          : '运行中（/push off 暂停全部，/push quiet 只关提醒）'
      const promptLabel = promptState === 'on' ? '已注册生效' : promptState === 'failed' ? '已配置但注册失败' : '已关闭'
      const nudgeLabel = nudgeState === 'on'
        ? `已挂载（每条人指令最多 ${config.nudges.maxPerTurn} 次提醒，每次提醒会让 Agent 再走一步）`
        : nudgeState === 'failed' ? '已配置但监听器挂载失败' : '已关闭'
      return [
        `Push 状态：${modeLabel}`,
        `模型：${model}（${matched ? '匹配' : '不匹配'} models 配置）`,
        `系统提示词：${promptLabel}；收尾提醒：${nudgeLabel}`,
        goalLine('zh'),
        workspaceLine('zh'),
        lastLine('zh'),
      ].filter((line) => line.length > 0).join('\n')
    }
    const modeLabel = mode === 'paused'
      ? 'paused for this session (/push on to resume)'
      : mode === 'quiet'
        ? 'quiet mode: doctrine only, reminders paused (/push on to resume)'
        : 'active for this session (/push off pauses all; /push quiet keeps only the doctrine)'
    const promptLabel = promptState === 'on' ? 'registered and active' : promptState === 'failed' ? 'configured but registration failed' : 'off'
    const nudgeLabel = nudgeState === 'on'
      ? `attached (up to ${config.nudges.maxPerTurn} reminders per human instruction; each reminder gives the agent another step)`
      : nudgeState === 'failed' ? 'configured but the listener failed to attach' : 'off'
    return [
      `Push status: ${modeLabel}`,
      `Model: ${model} (${matched ? 'matches' : 'does not match'} the models config)`,
      `Doctrine: ${promptLabel}; reminders: ${nudgeLabel}`,
      goalLine('en'),
      workspaceLine('en'),
      lastLine('en'),
    ].filter((line) => line.length > 0).join('\n')
  }

  if (config.command.enabled && typeof commands?.register === 'function') {
    ctx.effect(() => commands.register({
      name: 'push',
      description: commandText(
        '查看或切换本会话的 Push 行动鞭策：/push [status|on|off|quiet]',
        'Show or toggle Push action nudges for this session: /push [status|on|off|quiet]',
      ),
      input: { hint: 'status | on | off | quiet' },
      handler: (invocation) => {
        const agent = invocation?.agent
        if (agent === undefined || agent === null || typeof agent.id !== 'string') {
          return { kind: 'error', text: commandText('Push 需要在一个活跃会话中使用。', 'Push needs an active session.') }
        }
        const argument = String(invocation?.rawInput ?? '').trim().toLowerCase()
        if (argument === 'off' || argument === 'pause') {
          paused.add(agent.id)
          quiet.delete(agent.id)
          return {
            kind: 'success',
            text: commandText(
              '本会话已暂停 Push：系统提示词中的 Push 段落和收尾提醒都不再生效。输入 /push on 恢复。',
              'Push is paused for this session: its prompt section and turn reminders are inactive. Run /push on to resume.',
            ),
          }
        }
        if (argument === 'quiet' || argument === 'gentle') {
          paused.delete(agent.id)
          quiet.add(agent.id)
          return {
            kind: 'success',
            text: commandText(
              '本会话已切换为安静模式：保留系统提示词里的 Push 准则，但收尾提醒暂停。输入 /push on 恢复正常。',
              'Quiet mode is on for this session: the Push doctrine stays in the prompt, turn reminders are paused. Run /push on to resume both.',
            ),
          }
        }
        if (argument === 'on' || argument === 'resume') {
          paused.delete(agent.id)
          quiet.delete(agent.id)
          return {
            kind: 'success',
            text: commandText('本会话已恢复 Push 的准则与提醒。', 'Push doctrine and reminders are active for this session again.'),
          }
        }
        if (argument === '' || argument === 'status') return { kind: 'success', text: describeStatus(agent) }
        return {
          kind: 'error',
          text: commandText('用法：/push [status|on|off|quiet]', 'Usage: /push [status|on|off|quiet]'),
        }
      },
    }))
  } else if (config.command.enabled) {
    warn('push: the command registry is unavailable; /push was not registered')
  }

  // ---- Own all registrations and per-agent state -------------------------
  ctx.effect(() => {
    const offs = []
    try {
      stopListenerOff = ctx.on('agent/turn-stopping', onTurnStopping)
      listenerAttached = true
      // A separate listener moves the reminder hook after workspace-changes on
      // the first real turn, when every plugin has finished registering.
      const offSession = ctx.on('session/event', onSessionEvent)
      if (typeof offSession === 'function') offs.push(offSession)
      offs.push(ctx.on('agent/disposed', (payload) => {
        const id = payload?.agent?.id
        if (typeof id !== 'string') return
        trackers.delete(id)
        paused.delete(id)
        quiet.delete(id)
        stats.delete(id)
      }))
    } catch (error) {
      warn(`push: could not attach lifecycle listeners: ${String(error?.message ?? error)}`)
    }
    return () => {
      if (typeof stopListenerOff === 'function') {
        try {
          stopListenerOff()
        } catch {
          // Already removed with the plugin.
        }
      }
      stopListenerOff = null
      stopListenerMoved = false
      for (const off of offs) {
        try {
          if (typeof off === 'function') off()
        } catch {
          // Already removed with the plugin.
        }
      }
      listenerAttached = false
      trackers.clear()
      paused.clear()
      quiet.clear()
      stats.clear()
    }
  })
}
