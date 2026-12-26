/**
 * Pure push decision at the turn-stopping checkpoint.
 */

import { changeRequiresSource, claimsRequestedWork, detectDeferral, detectRisks, detectStall, hasBlockerExplanation, hasUnverifiedAssertion, isActionableRequest, isChangeRequest, isGoalChangeRequest, requestedDeliverables } from './detectors.js'
import { effectiveActivity } from './tracker.js'

/**
 * Decide whether the open turn needs one more steered step.
 *
 * @param {object} tracker folded session facts for the current turn.
 * @param {number} turn turn number from the turn-stopping payload.
 * @param {{ enabled: boolean, maxPerTurn: number, act: boolean, reviewAfterAction: boolean, stall?: boolean, goalRounds?: boolean }} config
 * @returns {{ kind: 'act' | 'review', stage: number, signals: string[] } | null}
 */
export function decide(tracker, turn, config) {
  if (!config || config.enabled !== true) return null
  if (tracker === null || typeof tracker !== 'object') return null
  if (tracker.turn !== turn) return null
  if (tracker.humanInTurn !== true) return null
  if (tracker.planActive === true) return null
  // The goal loop is closing and has asked for a closing message without tools.
  if (tracker.wrapupActive === true) return null
  const goalRound = tracker.turnIsGoal === true && tracker.instructionKind === 'goal'
  if (goalRound && config.goalRounds === false) return null
  if (!Number.isInteger(config.maxPerTurn) || tracker.nudgesThisTurn >= config.maxPerTurn) return null
  if (tracker.lastAssistantHasToolCalls === true) return null
  // A reply cut off at the output-token ceiling is not a finished choice; do not push on it.
  if (tracker.lastFinishKind === 'max-tokens') return null

  const text = typeof tracker.lastAssistantText === 'string' ? tracker.lastAssistantText.trim() : ''
  if (text.length === 0) return null
  // A goal round continues an objective the person already set; anything else must read as work.
  const actionable = goalRound || isActionableRequest(tracker.humanText)
  // A pure question is not pushed toward acting, but an unverified "it should
  // run" claim after tool use still deserves the review check.
  const reviewUnverifiedAnswer = !actionable && config.reviewAfterAction === true && tracker.actionCalls > 0 && hasUnverifiedAssertion(text)
  if (!actionable && !reviewUnverifiedAnswer) return null

  const stage = tracker.nudgesThisTurn + 1
  const reminded = tracker.nudgesThisTurn > 0
  const busySinceNudge = tracker.callsAfterNudge > 0
  const activity = effectiveActivity(tracker)

  if (actionable && config.act === true) {
    // Within a goal loop the objective frames the round even when a person steers mid-round.
    const objective = tracker.turnIsGoal === true ? tracker.goalObjective : ''
    const requestText = objective.length > 0 ? objective : tracker.humanText
    const deliverables = requestedDeliverables(requestText)
    const goalChangeRequest = tracker.turnIsGoal === true && isGoalChangeRequest(objective || tracker.humanText)
    const changeRequest = goalChangeRequest || isChangeRequest(tracker.humanText) || (objective.length > 0 && isChangeRequest(objective))
    const codeFixRequest = changeRequiresSource(requestText) || (objective.length > 0 && changeRequiresSource(tracker.humanText))
    // A change made through a script leaves no editing-tool call; a reply that
    // claims it is not reporting a plan.
    const completed = claimsRequestedWork(text, tracker.humanText) || (objective.length > 0 && claimsRequestedWork(text, objective))
    const deferral = detectDeferral(text, { writeCalls: activity.writeCalls, completed })
    const stall = config.stall === false ? [] : detectStall(text, {
      changeRequest,
      goalContext: tracker.turnIsGoal === true && changeRequest,
      writeCalls: activity.writeCalls,
      sourceWrites: activity.sourceWrites,
      testWrites: activity.testWrites,
      noteWrites: activity.noteWrites,
      delegated: tracker.delegateCalls > 0,
      humanText: tracker.humanText,
      allowNoteDeliveries: deliverables.docs,
      allowTestDeliveries: deliverables.tests,
      codeFixRequest,
    })
    const signals = [...deferral, ...stall.filter((signal) => !deferral.includes(signal))]
    // After a reminder a stall only counts again when the agent went back to
    // its tools and still delivered nothing; a reply that only explains why it
    // stopped is taken at its word. Open defiance in the text always counts.
    // A second reminder is still justified when, after the first one, the model
    // only rewords the same deferral or open problem without naming a concrete
    // blocker. A plain explanation with a blocker is taken at its word.
    const stubborn = stall.some((signal) => signal === 'open_problem' || signal === 'deferred_work')
    const stalled = stall.length > 0 && (!reminded || busySinceNudge || (stubborn && !hasBlockerExplanation(text)))
    if (deferral.length > 0 || stalled) return { kind: 'act', stage, signals }
  }

  if (config.reviewAfterAction === true && (tracker.actionCalls > 0 || activity.sourceWrites > 0)) {
    // After a reminder, only review again when the agent actually acted on it.
    if (tracker.nudgesThisTurn === 0 || tracker.actionCallsAfterNudge > 0) {
      const signals = detectRisks(text)
      if (signals.length > 0) return { kind: 'review', stage, signals }
    }
  }

  return null
}
