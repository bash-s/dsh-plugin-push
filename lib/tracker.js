/**
 * Pure fold over durable Session events.
 *
 * The tracker keeps only what the push decision needs for the open turn: the
 * latest instruction and where it came from, tool activity by kind, whether
 * plan mode is active, how many push reminders already entered this turn, and
 * the latest assistant text. It is rebuilt from the session log, so resume,
 * fork, and plugin reload do not rely on process memory.
 *
 * Instructions arrive from more than the keyboard. A `/goal` objective drives
 * automatic rounds that enter the log as `goal`-sourced messages, and those
 * rounds are exactly where an agent can spend turn after turn measuring without
 * changing anything. The fold therefore reads the objective out of each round
 * message and remembers how earlier rounds ended.
 */

import { classifyWriteTarget, isExternalWorkspaceMutation, toolEffect } from './tools.js'

/** Source kind recorded on every steered reminder; also how the fold recognises its own messages. */
export const PUSH_SOURCE_KIND = 'push'
/** Source kind of an automatic goal-round message. */
export const GOAL_SOURCE_KIND = 'goal'
/** Source kind of the closing message a terminal goal update injects. */
const GOAL_WRAPUP_SOURCE_KIND = 'tool-goal'
/** Earlier turns kept for the "how did recent rounds end" context. */
export const HISTORY_LIMIT = 12

const GOAL_ROUND_RE = /^<goal_round>\s*\n\s*Objective:\s*("(?:[^"\\]|\\.)*")\s*\n\s*Round:\s*(\d+)\s*\/\s*(\d+)/

/**
 * Read the objective and round numbers out of a goal-round message.
 *
 * @param {string} text the message text.
 * @param {{ round?: number }} source the message source.
 * @returns {{ objective: string, round: number, max: number } | null}
 */
export function parseGoalRound(text, source) {
  const match = typeof text === 'string' ? GOAL_ROUND_RE.exec(text) : null
  if (match === null) return null
  const max = Number(match[3])
  const round = Number(match[2])
  if (!Number.isFinite(round) || !Number.isFinite(max)) return null
  return { objective: decodeObjective(match[1]), round, max }
}

/** Decode the quoted objective; a non-JSON escape still yields readable text rather than nothing. */
function decodeObjective(quoted) {
  try {
    const parsed = JSON.parse(quoted)
    return typeof parsed === 'string' ? parsed.trim() : ''
  } catch {
    return quoted.slice(1, -1).replace(/\\"/g, '"').trim()
  }
}

/**
 * Initial tracker state before any event.
 *
 * Counters named `…Calls` cover everything since the latest instruction or
 * reminder; `…AfterNudge` only since the latest reminder; `turn…` counts cover
 * the whole turn and survive a mid-turn instruction.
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
    /** Which producer carried the latest instruction: 'user', 'goal', or 'agent-message'. */
    instructionKind: null,
    /** The current turn was opened by a goal-round message. */
    turnIsGoal: false,
    goalRound: 0,
    goalMaxRounds: 0,
    goalObjective: '',
    /** A terminal goal update asked for the closing message; the turn must end on its own terms. */
    wrapupActive: false,
    nudgesThisTurn: 0,
    readCalls: 0,
    runCalls: 0,
    writeCalls: 0,
    sourceWrites: 0,
    testWrites: 0,
    noteWrites: 0,
    delegateCalls: 0,
    /** Commands and file edits since the latest instruction (never reads). */
    actionCalls: 0,
    actionCallsAfterNudge: 0,
    /** Every tool call since the latest reminder, reads included. */
    callsAfterNudge: 0,
    turnSourceWrites: 0,
    lastAssistantText: '',
    /** The last stall reply quoted by this turn's previous Push reminder. */
    lastNudgedText: '',
    lastAssistantHasToolCalls: false,
    lastFinishKind: null,
    /** Latest turns, oldest first: `{ turn, goal, delivered }`. */
    history: [],
    /** Consecutive finished goal rounds, before this one, that delivered no source write. */
    stalledGoalRounds: 0,
    /**
     * Files the turn had changed as of the latest `workspace/changes` summary,
     * excluding files already accounted for before the latest instruction or
     * reminder. These come from DSH's git snapshots, so they also see changes
     * made through the shell.
     */
    workspaceFiles: 0,
    workspaceSourceFiles: 0,
    workspaceTestFiles: 0,
    workspaceNoteFiles: 0,
    /** Latest cumulative turn summary: path -> change signature. */
    workspaceSnapshot: {},
    /** Snapshot as of the latest instruction/reminder; later differences are new work. */
    workspaceBaseline: {},
    /** Summary events actually received with a payload (current turn), and whether any was ever received. */
    workspaceSummarySeen: 0,
    workspaceSummaryEverSeen: false,
    /** Files in the latest raw turn summary, including untrusted external imports. */
    workspaceSummaryFiles: 0,
    /** A shell command imported/replaced files this turn (git pull/checkout, archive extraction, …). */
    workspaceExternalChanges: false,
  }
}

/** Counters that describe progress on the current instruction. */
const PROGRESS_KEYS = [
  'nudgesThisTurn', 'readCalls', 'runCalls', 'writeCalls', 'sourceWrites', 'testWrites', 'noteWrites',
  'delegateCalls', 'actionCalls', 'actionCallsAfterNudge', 'callsAfterNudge',
  'workspaceFiles', 'workspaceSourceFiles', 'workspaceTestFiles', 'workspaceNoteFiles',
]

/** Effective activity for the current instruction: tool-call counts plus net workspace changes. */
export function effectiveActivity(tracker) {
  const number = (value) => (Number.isFinite(value) ? value : 0)
  const sourceWrites = Math.max(number(tracker?.sourceWrites), number(tracker?.workspaceSourceFiles))
  return {
    readCalls: number(tracker?.readCalls),
    runCalls: number(tracker?.runCalls),
    writeCalls: Math.max(number(tracker?.writeCalls), number(tracker?.workspaceFiles)),
    sourceWrites,
    testWrites: Math.max(number(tracker?.testWrites), number(tracker?.workspaceTestFiles)),
    noteWrites: Math.max(number(tracker?.noteWrites), number(tracker?.workspaceNoteFiles)),
    delegateCalls: number(tracker?.delegateCalls),
  }
}

/** Reset per-instruction workspace progress while keeping earlier changes as the new baseline. */
function resetWorkspaceProgress(state) {
  return {
    workspaceBaseline: { ...(state.workspaceSnapshot ?? {}) },
    workspaceFiles: 0,
    workspaceSourceFiles: 0,
    workspaceTestFiles: 0,
    workspaceNoteFiles: 0,
  }
}

/** Change signatures of one workspace summary's files. */
function snapshotSignatures(files) {
  const snapshot = {}
  for (const file of files) {
    if (file === null || typeof file !== 'object') continue
    const path = typeof file.path === 'string' && file.path.length > 0
      ? file.path
      : typeof file.display === 'string' ? file.display : ''
    if (path.length === 0) continue
    snapshot[path] = `${Number.isFinite(file.added) ? file.added : 0}:${Number.isFinite(file.deleted) ? file.deleted : 0}:${file.binary === true ? 'b' : ''}${file.oversized === true ? 'o' : ''}`
  }
  return snapshot
}

/**
 * Reconcile a turn's cumulative workspace summary with the latest baseline.
 * Only files new or changed since the baseline count as work on this instruction.
 */
function applyWorkspaceSummary(state, data) {
  const summary = data?.summary ?? (Array.isArray(data?.files) ? data : null)
  if (!summary || !Array.isArray(summary.files)) return state
  const current = snapshotSignatures(summary.files)
  const baseline = state.workspaceBaseline ?? {}
  const touched = []
  const paths = new Set([...Object.keys(baseline), ...Object.keys(current)])
  for (const path of paths) {
    if (baseline[path] !== current[path]) touched.push(path)
  }
  const counts = { source: 0, test: 0, note: 0 }
  for (const path of touched) counts[classifyWriteTarget(path)] += 1
  const trusted = state.workspaceExternalChanges !== true
  return {
    ...state,
    workspaceSnapshot: current,
    workspaceFiles: trusted ? touched.length : 0,
    workspaceSourceFiles: trusted ? counts.source : 0,
    workspaceTestFiles: trusted ? counts.test : 0,
    workspaceNoteFiles: trusted ? counts.note : 0,
    workspaceSummarySeen: (Number.isFinite(state.workspaceSummarySeen) ? state.workspaceSummarySeen : 0) + 1,
    workspaceSummaryEverSeen: true,
    workspaceSummaryFiles: Number.isFinite(summary.total) ? summary.total : summary.files.length,
  }
}

/** Whether the turn as a whole changed at least one source/config file. */
function turnDeliveredSource(state) {
  if (state.turnSourceWrites > 0) return true
  if (state.workspaceExternalChanges === true) return false
  return Object.keys(state.workspaceSnapshot ?? {}).some((path) => classifyWriteTarget(path) === 'source')
}

/** Once an external import is seen, no summary from this turn is trusted as delivery. */
function markExternalWorkspaceChange(state) {
  if (state.workspaceExternalChanges === true) return state
  return {
    ...state,
    workspaceExternalChanges: true,
    workspaceFiles: 0,
    workspaceSourceFiles: 0,
    workspaceTestFiles: 0,
    workspaceNoteFiles: 0,
  }
}

/** A fresh reply slot: the previous assistant text no longer describes where things stand. */
const FRESH_REPLY = { lastAssistantText: '', lastAssistantHasToolCalls: false, lastFinishKind: null }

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

/** Record on one tool call of each class. */
function recordEffect(state, effect) {
  if (effect.kind === 'read') return { ...state, readCalls: state.readCalls + 1, callsAfterNudge: state.callsAfterNudge + 1 }
  const base = {
    ...state,
    actionCalls: state.actionCalls + 1,
    actionCallsAfterNudge: state.actionCallsAfterNudge + 1,
    callsAfterNudge: state.callsAfterNudge + 1,
  }
  if (effect.kind === 'write') {
    const target = effect.target === 'test' || effect.target === 'note' ? effect.target : 'source'
    return {
      ...base,
      writeCalls: state.writeCalls + 1,
      sourceWrites: state.sourceWrites + (target === 'source' ? 1 : 0),
      testWrites: state.testWrites + (target === 'test' ? 1 : 0),
      noteWrites: state.noteWrites + (target === 'note' ? 1 : 0),
      turnSourceWrites: state.turnSourceWrites + (target === 'source' ? 1 : 0),
    }
  }
  if (effect.kind === 'delegate') return { ...base, delegateCalls: state.delegateCalls + 1 }
  return { ...base, runCalls: state.runCalls + 1 }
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
        instructionKind: null,
        turnIsGoal: false,
        goalRound: 0,
        goalMaxRounds: 0,
        goalObjective: '',
        wrapupActive: false,
        turnSourceWrites: 0,
        lastNudgedText: '',
        workspaceSnapshot: {},
        workspaceBaseline: {},
        workspaceSummarySeen: 0,
        workspaceSummaryFiles: 0,
        workspaceExternalChanges: false,
        ...Object.fromEntries(PROGRESS_KEYS.map((key) => [key, 0])),
        ...FRESH_REPLY,
      }
    case 'turn/end': {
      if (state.humanInTurn !== true) return state
      const goal = state.turnIsGoal === true
      const delivered = turnDeliveredSource(state)
      const history = [...state.history, { turn: state.turn, goal, delivered }]
      return {
        ...state,
        history: history.length > HISTORY_LIMIT ? history.slice(history.length - HISTORY_LIMIT) : history,
        stalledGoalRounds: goal ? (delivered ? 0 : state.stalledGoalRounds + 1) : state.stalledGoalRounds,
      }
    }
    case 'plan/mode':
      return { ...state, planActive: data.active === true }
    case 'goal/change': {
      // A new or reworded objective resets the streak; a finished one ends it.
      if (data.operation === 'create' || data.operation === 'edit' || data.operation === 'clear') {
        return { ...state, stalledGoalRounds: 0, history: [] }
      }
      return state
    }
    case 'user/message': {
      const sourceKind = data.source?.kind
      if (sourceKind === GOAL_WRAPUP_SOURCE_KIND) return { ...state, wrapupActive: true }
      if (sourceKind === PUSH_SOURCE_KIND) {
        return {
          ...state,
          nudgesThisTurn: state.nudgesThisTurn + 1,
          actionCallsAfterNudge: 0,
          callsAfterNudge: 0,
          lastNudgedText: state.lastAssistantText || state.lastNudgedText,
          ...resetWorkspaceProgress(state),
          ...FRESH_REPLY,
        }
      }
      const text = extractText(data.content)
      const isHuman = sourceKind === 'user'
      const isGoal = sourceKind === GOAL_SOURCE_KIND
      // dsh-supervisor sends follow-up instructions to its workers as
      // source.kind="coordinator"; they are the subagent's new instruction just
      // like the native agent-message task.
      const isDelegation = state.acceptAgentMessages === true && (sourceKind === 'agent-message' || sourceKind === 'coordinator')
      if (!isHuman && !isGoal && !isDelegation) return state
      const parsed = isGoal ? parseGoalRound(text, data.source ?? {}) : null
      const goalRound = parsed?.round ?? (isGoal ? (Number.isInteger(data.source?.round) ? data.source.round : 0) : state.goalRound)
      return {
        ...state,
        humanText: parsed?.objective || text,
        humanInTurn: true,
        instructionKind: isHuman ? 'user' : isGoal ? 'goal' : 'agent-message',
        // A person steering mid-round joins that round; the round stays a goal round.
        turnIsGoal: state.turnIsGoal || isGoal,
        goalRound,
        goalMaxRounds: parsed?.max ?? state.goalMaxRounds,
        goalObjective: parsed?.objective || (isGoal ? text : state.goalObjective),
        wrapupActive: false,
        lastNudgedText: '',
        ...resetWorkspaceProgress(state),
        ...Object.fromEntries(PROGRESS_KEYS.map((key) => [key, 0])),
        ...FRESH_REPLY,
      }
    }
    case 'workspace/changes':
      return applyWorkspaceSummary(state, data)
    case 'assistant/message': {
      const content = data.message?.content
      const text = extractText(content)
      const hasToolCalls = Array.isArray(content) && content.some((block) => block && block.type === 'tool-call')
      const finishKind = finishKindOf(data.stream)
      if (text === state.lastAssistantText && hasToolCalls === state.lastAssistantHasToolCalls && finishKind === state.lastFinishKind) return state
      return { ...state, lastAssistantText: text, lastAssistantHasToolCalls: hasToolCalls, lastFinishKind: finishKind }
    }
    case 'tool/call': {
      const next = recordEffect(state, toolEffect(data.name, data.arguments))
      return isExternalWorkspaceMutation(data.name, data.arguments) ? markExternalWorkspaceChange(next) : next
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
