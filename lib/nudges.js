/**
 * Model-facing reminder texts steered at the turn-stopping checkpoint.
 *
 * Reminders are short, typed, and bounded: the plugin adds an extra model step
 * only when its detectors fire, and never more than `maxPerTurn` times.
 */

import { hasCjk } from './detectors.js'

/** Choose the reminder language: explicit config, or follow the human message. */
export function resolveNudgeLocale(configured, humanText) {
  if (configured === 'zh' || configured === 'en') return configured
  return hasCjk(humanText) ? 'zh' : 'en'
}

const ZH_CAUSE = {
  offers_to_act: '停在征求同意或"我可以帮你"上，而不是直接动手',
  hands_work_to_user: '把下一步交给用户自己去做',
  promise_without_action: '只是承诺要做，没有真正动手',
  plan_only: '只给出了方案或步骤',
  unfinished: '答复里还有未完成的部分',
  hedge: '结论含糊或没有经过实际验证',
  terse: '答复过短，用户看不出做了什么、为什么和是否验证过',
}

const EN_CAUSE = {
  offers_to_act: 'offering to act or asking for permission instead of acting',
  hands_work_to_user: 'leaving the next steps for the user to do',
  promise_without_action: 'promising to act without doing it',
  plan_only: 'only giving a plan or a step list',
  unfinished: 'saying that work is still unfinished',
  hedge: 'hedged or unverified conclusions',
  terse: 'a reply too short to show what was done, why, and whether it was verified',
}

const ZH_SHORT = {
  offers_to_act: '在征求同意而非行动',
  hands_work_to_user: '把步骤交回用户',
  promise_without_action: '只承诺未动手',
  plan_only: '只给方案',
  unfinished: '还有未完成部分',
  hedge: '结论含糊/未验证',
  terse: '答复过短',
}

const EN_SHORT = {
  offers_to_act: 'offering instead of acting',
  hands_work_to_user: 'handing steps back to the user',
  promise_without_action: 'promising without acting',
  plan_only: 'plan only',
  unfinished: 'unfinished work',
  hedge: 'hedged or unverified',
  terse: 'reply too short',
}

function causeLine(signals, locale) {
  const labels = (Array.isArray(signals) ? signals : [])
    .map((signal) => (locale === 'en' ? EN_CAUSE : ZH_CAUSE)[signal])
    .filter((label) => typeof label === 'string' && label.length > 0)
  if (labels.length === 0) return ''
  return locale === 'en'
    ? `Detected signal${labels.length > 1 ? 's' : ''}: ${labels.join('; ')}.`
    : `检测到的信号：${labels.join('；')}。`
}

function shortSignals(signals, locale) {
  const map = locale === 'en' ? EN_SHORT : ZH_SHORT
  const labels = []
  for (const signal of Array.isArray(signals) ? signals : []) {
    const label = map[signal]
    if (typeof label === 'string' && !labels.includes(label)) labels.push(label)
  }
  return labels
}

/** Short localized labels for the signals behind a reminder (used by /push status). */
export function signalSummary(signals, locale = 'zh') {
  const labels = shortSignals(signals, locale === 'en' ? 'en' : 'zh')
  return labels.join(locale === 'en' ? ', ' : '、')
}

function zhObservation(tracker, stage) {
  if (stage >= 2) {
    return tracker.actionCallsAfterNudge > 0
      ? '上次提醒后你做过一些操作，但收尾仍然停在说明或征求同意上。'
      : '自上次提醒以来，没有检测到执行类工具调用。'
  }
  if (tracker.actionCalls > 0) return '本轮你做过一些操作，但收尾仍把后续留给了用户或在征求同意。'
  if (tracker.readCalls > 0) return '本轮你只做了只读调查，还没有实际改动或执行。'
  return '本轮你还没有调用任何执行工具。'
}

function enObservation(tracker, stage) {
  if (stage >= 2) {
    return tracker.actionCallsAfterNudge > 0
      ? 'You did some work after the last reminder, but still ended by explaining or asking for permission.'
      : 'No action-type tool calls have been detected since the last reminder.'
  }
  if (tracker.actionCalls > 0) return 'You did some work this turn, but ended by leaving the next steps to the user or asking for permission.'
  if (tracker.readCalls > 0) return 'This turn only read or inspected; nothing has actually been changed or executed yet.'
  return 'No execution tool has been called this turn.'
}

function zhAct(stage, max, tracker, signals) {
  if (stage >= 2) {
    return [
      `[Push 提醒 ${stage}/${max}，最后一次] 上一次提醒后你仍然停在说明、承诺或提问上，没有真正执行。`,
      zhObservation(tracker, stage),
      causeLine(signals, 'zh'),
      '这一步直接做：能用现有工具完成的，立即调用工具去做；不要再道歉、复述计划或说"我现在开始"。做完报告实际验证结果。',
      '确实做不到，就说明具体阻碍（缺少权限、工具不可用、信息只能由用户提供等），只问最少的问题并附上推荐选项。',
      '如果已经完成或用户只要建议，直接给简洁可信的最终答复。',
    ].filter((line) => line.length > 0).join('\n')
  }
  return [
    `[Push 提醒 ${stage}/${max}] 你刚才停在了说明而不是交付上：把下一步留给用户、征求同意，或只承诺要做却没有动手。`,
    zhObservation(tracker, stage),
    causeLine(signals, 'zh'),
    '现在重新判断并直接推进：',
    '- 用户要的是结果时，用现有工具在这一步真正开始做。不要重复计划，也不要再问"需要我帮你吗"。',
    '- 动手前确保可回退（Git 分支/提交，或备份要改的文件），完成后实际验证并说明结果。',
    '- 指令模糊就按你认为最稳妥有效的方案执行，用一两句话说明假设和理由；只有不可逆、代价大或必须用户本人决定时才停下，给出带推荐的选项。',
    '- 如果用户只要解释/评审，或确实已完成，直接给出最终答复并说明依据，不要为了显得努力而乱改。',
  ].filter((line) => line.length > 0).join('\n')
}

function enAct(stage, max, tracker, signals) {
  if (stage >= 2) {
    return [
      `[Push check ${stage}/${max} — final reminder] After the previous reminder you still stopped at explaining, promising, or asking instead of acting.`,
      enObservation(tracker, stage),
      causeLine(signals, 'en'),
      'Act in this step: if the next step can be done with the tools you have, call them now. Do not apologize, restate the plan, or say "I will start now"; report what you actually verified when done.',
      'If you truly cannot do it, state the specific blocker (missing permission, unavailable tool, information only the user has) and ask only the minimum question, with your recommended option.',
      'If the task is already done or the user only wanted advice, give a concise, honest final answer.',
    ].filter((line) => line.length > 0).join('\n')
  }
  return [
    `[Push check ${stage}/${max}] You stopped at explaining instead of delivering: leaving the next steps to the user, asking for permission, or promising to act without doing it.`,
    enObservation(tracker, stage),
    causeLine(signals, 'en'),
    'Reassess and move it forward now:',
    '- When the user asked for a result, start or continue doing it with your tools in this step. Do not restate the plan or ask "Would you like me to…?".',
    '- Make sure you can roll back first (a Git branch/commit, or backups of the files you will change). After acting, verify the result and report what you verified.',
    '- For a vague request, proceed with the approach you judge safest and most effective; state your assumption and reason in a sentence or two. Stop only for irreversible, costly, or personal decisions, then offer options with your recommendation first.',
    '- If the user only wanted an explanation or review, or the work is genuinely done, give your final answer with the evidence. Do not make unnecessary changes just to look busy.',
  ].filter((line) => line.length > 0).join('\n')
}

function zhReview(signals) {
  return [
    '[Push 终检] 在交付前再核对一遍，并直接修正发现的问题：',
    causeLine(signals, 'zh'),
    '- 任务真的完成了吗？实际运行相关检查或测试并读结果；没验证就如实说明，不要用"应该没问题"。',
    '- 有未完成的部分、TODO，或猜出来却没确认的风险吗？能修就修，能验证就验证备份和回退路径。',
    '- 用户能看懂吗？用通俗的话说明改了什么、为什么这样做、对他有什么影响、如何回退；有多个选项时推荐项放第一并说明代价。',
    '- 有返工、踩坑或被纠正吗？把可复用的教训简短、具体地写进项目的 AGENTS.md（没有合适的就写到 docs/ 下的工作笔记）。',
    '若已完成并验证，直接给出最终答复，不必再调工具；还有能做的就继续。不要为了显得努力而重复劳动或编造。',
  ].filter((line) => line.length > 0).join('\n')
}

function enReview(signals) {
  return [
    '[Push final check] Before delivering, go through this once more and fix what you find:',
    causeLine(signals, 'en'),
    '- Is the task actually complete? Run the relevant checks or tests and read the results. If you could not verify something, say so plainly; do not write "should be fine".',
    '- Anything unfinished, a TODO, or a guessed-but-unconfirmed risk? Fix or verify it now, including that backups and the rollback path work.',
    '- Can the user understand it? Explain in plain language what changed, why you chose this approach, what it means for them, and how to roll back. When there are options, put your recommendation first and explain the trade-off.',
    '- Did you hit rework, a pitfall, or a correction? Add the reusable lesson briefly and concretely to the project\'s AGENTS.md (or a note under docs/ when that fits better).',
    'If everything is complete and verified, give the final answer now without more tools; if something remains that you can do, do it. Do not repeat work or invent results to look diligent.',
  ].filter((line) => line.length > 0).join('\n')
}

/**
 * Build one reminder and its short notice summary.
 *
 * @param {{ kind: 'act' | 'review', stage: number, max: number, tracker: object, locale: 'zh' | 'en', signals?: string[] }} input
 * @returns {{ text: string, summary: string }}
 */
export function buildNudge(input) {
  const { kind, stage, max, tracker, locale } = input
  const signals = Array.isArray(input.signals) ? input.signals : []
  if (locale === 'en') {
    if (kind === 'review') {
      return {
        text: enReview(signals),
        summary: `Push final check: ${shortSignals(signals, 'en').join(', ') || 'verify completeness, honesty, and plain-language explanation'}`,
      }
    }
    return {
      text: enAct(stage, max, tracker, signals),
      summary: `Push reminder ${stage}/${max}: ${shortSignals(signals, 'en').join(', ') || 'move from explanation to actually doing the work'}`,
    }
  }
  if (kind === 'review') {
    return {
      text: zhReview(signals),
      summary: `Push 终检：${shortSignals(signals, 'zh').join('、') || '核对完成度、验证、诚实说明与通俗解释'}`,
    }
  }
  return {
    text: zhAct(stage, max, tracker, signals),
    summary: `Push 提醒 ${stage}/${max}：${shortSignals(signals, 'zh').join('、') || '请把任务落到实处，而不是停在说明上'}`,
  }
}
