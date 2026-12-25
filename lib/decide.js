/**
 * Pure push decision at the turn-stopping checkpoint.
 */

import { detectDeferral, detectRisks, isActionableRequest } from './detectors.js'

/**
 * Decide whether the open turn needs one more steered step.
 *
 * @param {object} tracker folded session facts for the current turn.
 * @param {number} turn turn number from the turn-stopping payload.
 * @param {{ enabled: boolean, maxPerTurn: number, act: boolean, reviewAfterAction: boolean }} config
 * @returns {{ kind: 'act' | 'review', stage: number, signals: string[] } | null}
 */
export function decide(tracker, turn, config) {
  if (!config || config.enabled !== true) return null
  if (tracker === null || typeof tracker !== 'object') return null
  if (tracker.turn !== turn) return null
  if (tracker.humanInTurn !== true) return null
  if (tracker.planActive === true) return null
  if (!Number.isInteger(config.maxPerTurn) || tracker.nudgesThisTurn >= config.maxPerTurn) return null
  if (tracker.lastAssistantHasToolCalls === true) return null
  // A reply cut off at the output-token ceiling is not a finished choice; do not push on it.
  if (tracker.lastFinishKind === 'max-tokens') return null

  const text = typeof tracker.lastAssistantText === 'string' ? tracker.lastAssistantText.trim() : ''
  if (text.length === 0) return null
  if (!isActionableRequest(tracker.humanText)) return null

  const stage = tracker.nudgesThisTurn + 1
  const actionCalls = Number.isFinite(tracker.actionCalls) ? tracker.actionCalls : 0

  if (config.act === true) {
    const signals = detectDeferral(text, { actionCalls })
    if (signals.length > 0) return { kind: 'act', stage, signals }
  }

  if (config.reviewAfterAction === true && actionCalls > 0) {
    // After a reminder, only review again when the agent actually acted on it.
    if (tracker.nudgesThisTurn === 0 || tracker.actionCallsAfterNudge > 0) {
      const signals = detectRisks(text)
      if (signals.length > 0) return { kind: 'review', stage, signals }
    }
  }

  return null
}
