/**
 * Pure fold over durable Session events.
 *
 * The tracker keeps only what the push decision needs for the open turn: the
 * latest human instruction, tool activity, whether plan mode is active, how
 * many push reminders already entered this turn, and the latest assistant text.
 * It is rebuilt from the session log, so resume, fork, and plugin reload do not
 * rely on process memory.
 */

import { classifyTool } from './tools.js'

/** Source kind recorded on every steered reminder; also how the fold recognises its own messages. */
export const PUSH_SOURCE_KIND = 'push'

/**
 * Initial tracker state before any event.
 *
 * @param {{ subagent?: boolean }} [options] subagent sessions receive their
 *   task from the parent agent as an `agent-message` source; only those
 *   sessions treat that source as the instruction for the turn.
 */
export function initTracker(options = {}) {
  return {
    turn: 0,
    planActive: false,
    acceptAgentMessages: options.subagent === true,
    humanText: '',
    humanInTurn: false,
    nudgesThisTurn: 0,
    actionCalls: 0,
    readCalls: 0,
    actionCallsAfterNudge: 0,
    lastAssistantText: '',
    lastAssistantHasToolCalls: false,
    lastFinishKind: null,
  }
}

/**
 * Read the terminal finish reason from a compact assistant stream.
 * `assistant/message.stream` keeps finish chunks raw, so the kind is durable
 * and available before `turn/end` is appended.
 */
export function finishKindOf(stream) {
  if (!Array.isArray(stream)) return null
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (record?.type === 'chunk' && record.chunk?.type === 'finish') {
      const kind = record.chunk.reason?.kind
      return typeof kind === 'string' ? kind : null
    }
  }
  return null
}

/** Join the text blocks of one model-facing content array. */
export function extractText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/**
 * Apply one committed Session event and return the next tracker state.
 * Returns the same reference when the event is irrelevant.
 *
 * @param {ReturnType<typeof initTracker>} state
 * @param {{ type?: string, data?: any }} event
 */
export function applyEvent(state, event) {
  const type = event?.type
  const data = event?.data
  if (typeof type !== 'string' || data === null || typeof data !== 'object') return state

  switch (type) {
    case 'turn/start':
      return {
        ...state,
        turn: typeof data.turn === 'number' ? data.turn : state.turn,
        humanText: '',
        humanInTurn: false,
        nudgesThisTurn: 0,
        actionCalls: 0,
        readCalls: 0,
        actionCallsAfterNudge: 0,
        lastAssistantText: '',
        lastAssistantHasToolCalls: false,
        lastFinishKind: null,
      }
    case 'plan/mode':
      return { ...state, planActive: data.active === true }
    case 'user/message': {
      const sourceKind = data.source?.kind
      if (sourceKind === 'user' || (state.acceptAgentMessages === true && sourceKind === 'agent-message')) {
        return {
          ...state,
          humanText: extractText(data.content),
          humanInTurn: true,
          nudgesThisTurn: 0,
          actionCalls: 0,
          readCalls: 0,
          actionCallsAfterNudge: 0,
          lastAssistantText: '',
          lastAssistantHasToolCalls: false,
          lastFinishKind: null,
        }
      }
      if (sourceKind === PUSH_SOURCE_KIND) {
        return {
          ...state,
          nudgesThisTurn: state.nudgesThisTurn + 1,
          actionCallsAfterNudge: 0,
          lastAssistantText: '',
          lastAssistantHasToolCalls: false,
          lastFinishKind: null,
        }
      }
      return state
    }
    case 'assistant/message': {
      const content = data.message?.content
      const text = extractText(content)
      const hasToolCalls = Array.isArray(content) && content.some((block) => block && block.type === 'tool-call')
      const finishKind = finishKindOf(data.stream)
      if (text === state.lastAssistantText && hasToolCalls === state.lastAssistantHasToolCalls && finishKind === state.lastFinishKind) return state
      return { ...state, lastAssistantText: text, lastAssistantHasToolCalls: hasToolCalls, lastFinishKind: finishKind }
    }
    case 'tool/call': {
      const classification = classifyTool(data.name)
      if (classification === 'read') return { ...state, readCalls: state.readCalls + 1 }
      return {
        ...state,
        actionCalls: state.actionCalls + 1,
        actionCallsAfterNudge: state.actionCallsAfterNudge + 1,
      }
    }
    default:
      return state
  }
}

/** Fold an ordered batch of events. */
export function applyEvents(state, events) {
  let next = state
  if (!Array.isArray(events)) return next
  for (const event of events) next = applyEvent(next, event)
  return next
}
