/**
 * Model-facing reminder texts steered at the turn-stopping checkpoint.
 *
 * Reminders are short, typed, and bounded: the plugin adds an extra model step
 * only when its detectors fire, and never more than `maxPerTurn` times. Each
 * reminder tells the model what was observed about its own turn, so it can see
 * the gap between measuring and changing.
 */

import { hasCjk } from './detectors.js'
import { effectiveActivity } from './tracker.js'

/** Choose the reminder language: explicit config, or follow the human message. */
export function resolveNudgeLocale(configured, humanText) {
  if (configured === 'zh' || configured === 'en') return configured
  return hasCjk(humanText) ? 'zh' : 'en'
}

/** Signals whose reminder is about a stall rather than a hand-back. */
const STALL_SIGNALS = ['analysis_only', 'open_problem', 'deferred_work']
/** Signals that name the hand-back itself; they describe the problem more precisely than a stall does. */
const HAND_BACK_SIGNALS = ['offers_to_act', 'hands_work_to_user']

const ZH_CAUSE = {
  offers_to_act: '停在征求同意或"我可以帮你"上，而不是直接动手',
  hands_work_to_user: '把下一步交给用户自己去做',
  promise_without_action: '只是承诺要做，没有真正动手',
  plan_only: '只给出了方案或步骤',
  analysis_only: '只做了测试、调查或分析，没有落地代码改动',
  open_problem: '答复里明确说有问题没有修复或解决',
  deferred_work: '把要做的事推到下一轮或后续步骤',
  unfinished: '答复里还有未完成的部分',
  hedge: '结论含糊或没有经过实际验证',
  terse: '答复过短，用户看不出做了什么、为什么和是否验证过',
}

const EN_CAUSE = {
  offers_to_act: 'offering to act or asking for permission instead of acting',
  hands_work_to_user: 'leaving the next steps for the user to do',
  promise_without_action: 'promising to act without doing it',
  plan_only: 'only giving a plan or a step list',
  analysis_only: 'testing, investigating, or analysing without delivering a code change',
  open_problem: 'reporting problems that were not fixed or resolved',
  deferred_work: 'moving the work to a later round or step',
  unfinished: 'saying that work is still unfinished',
  hedge: 'hedged or unverified conclusions',
  terse: 'a reply too short to show what was done, why, and whether it was verified',
}

const ZH_SHORT = {
  offers_to_act: '在征求同意而非行动',
  hands_work_to_user: '把步骤交回用户',
  promise_without_action: '只承诺未动手',
  plan_only: '只给方案',
  analysis_only: '只测试/分析、未落地改动',
  open_problem: '报告了未解决的问题',
  deferred_work: '把工作推到下一轮',
  unfinished: '还有未完成部分',
  hedge: '结论含糊/未验证',
  terse: '答复过短',
}

const EN_SHORT = {
  offers_to_act: 'offering instead of acting',
  hands_work_to_user: 'handing steps back to the user',
  promise_without_action: 'promising without acting',
  plan_only: 'plan only',
  analysis_only: 'testing/analysis only, nothing delivered',
  open_problem: 'reported problems left unfixed',
  deferred_work: 'deferred work to a later round',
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

/** Shorten a long objective to one readable line. */
function clip(text, limit) {
  const chars = Array.from(typeof text === 'string' ? text.trim() : '')
  return chars.length <= limit ? chars.join('') : `${chars.slice(0, limit).join('')}…`
}

/** Whether the reminder is about stopping short of the work rather than handing it back. */
function isStall(signals) {
  return signals.some((signal) => STALL_SIGNALS.includes(signal)) && !signals.some((signal) => HAND_BACK_SIGNALS.includes(signal))
}

function zhActivity(tracker) {
  const activity = effectiveActivity(tracker)
  const parts = [`读取/检索 ${activity.readCalls} 次`]
  if (activity.runCalls > 0) parts.push(`运行命令或测试 ${activity.runCalls} 次`)
  if (activity.writeCalls > 0) {
    const detail = [
      activity.sourceWrites > 0 ? `源码/配置 ${activity.sourceWrites}` : '',
      activity.testWrites > 0 ? `测试或基准 ${activity.testWrites}` : '',
      activity.noteWrites > 0 ? `文档或笔记 ${activity.noteWrites}` : '',
    ].filter(Boolean).join('、')
    parts.push(`修改文件 ${activity.writeCalls} 次（${detail}）`)
  }
  if (activity.delegateCalls > 0) parts.push(`委派子代理 ${activity.delegateCalls} 次`)
  return parts.join('；')
}

function enActivity(tracker) {
  const activity = effectiveActivity(tracker)
  const parts = [`${activity.readCalls} read/search call${activity.readCalls === 1 ? '' : 's'}`]
  if (activity.runCalls > 0) parts.push(`${activity.runCalls} command or test run${activity.runCalls === 1 ? '' : 's'}`)
  if (activity.writeCalls > 0) {
    const detail = [
      activity.sourceWrites > 0 ? `${activity.sourceWrites} source/config` : '',
      activity.testWrites > 0 ? `${activity.testWrites} test/benchmark` : '',
      activity.noteWrites > 0 ? `${activity.noteWrites} doc/note` : '',
    ].filter(Boolean).join(', ')
    parts.push(`${activity.writeCalls} file edit${activity.writeCalls === 1 ? '' : 's'} (${detail})`)
  }
  if (activity.delegateCalls > 0) parts.push(`${activity.delegateCalls} delegation${activity.delegateCalls === 1 ? '' : 's'}`)
  return parts.join('; ')
}

function zhObservation(tracker, stage) {
  const activity = zhActivity(tracker)
  const counts = effectiveActivity(tracker)
  if (stage >= 2) {
    if (tracker.callsAfterNudge === 0) return '自上次提醒以来，没有检测到任何工具调用。'
    if (counts.sourceWrites === 0) return `上次提醒后你又做了测试或调查，但仍然没有落地代码改动。本轮累计：${activity}。`
    return `上次提醒后你做过一些操作（${activity}），但收尾仍然停在说明或征求同意上。`
  }
  if (counts.sourceWrites > 0) return `本轮你做过一些操作（${activity}），但收尾仍把后续留给了用户或在征求同意。`
  if (counts.runCalls > 0 || counts.writeCalls > 0 || counts.delegateCalls > 0) {
    return `本轮${activity}——只做了测试、调查或记录，没有改动源代码、配置或任务要交付的文件。`
  }
  if (counts.readCalls > 0) return `本轮你只做了只读调查（${activity}），还没有实际改动或执行。`
  return '本轮你还没有调用任何执行工具。'
}

function enObservation(tracker, stage) {
  const activity = enActivity(tracker)
  const counts = effectiveActivity(tracker)
  if (stage >= 2) {
    if (tracker.callsAfterNudge === 0) return 'No tool calls have been detected since the last reminder.'
    if (counts.sourceWrites === 0) return `Since the last reminder you ran more tests or investigation but still delivered no code change. This turn so far: ${activity}.`
    return `You did more work after the last reminder (${activity}), but still ended by explaining or asking for permission.`
  }
  if (counts.sourceWrites > 0) return `You did some work this turn (${activity}), but ended by leaving the next steps to the user or asking for permission.`
  if (counts.runCalls > 0 || counts.writeCalls > 0 || counts.delegateCalls > 0) {
    return `This turn: ${activity} — only testing, investigating, or note-taking; no source code, configuration, or deliverable file was changed.`
  }
  if (counts.readCalls > 0) return `This turn only read or inspected (${activity}); nothing has actually been changed or executed yet.`
  return 'No execution tool has been called this turn.'
}

function goalRoundLabel(tracker) {
  if (Number.isInteger(tracker.goalRound) && tracker.goalRound > 0) {
    return tracker.goalMaxRounds > 0 ? `${tracker.goalRound}/${tracker.goalMaxRounds}` : String(tracker.goalRound)
  }
  return ''
}

function zhGoal(tracker) {
  if (tracker.turnIsGoal !== true) return []
  const lines = []
  const label = goalRoundLabel(tracker)
  const counts = effectiveActivity(tracker)
  if (tracker.goalObjective) lines.push(`当前目标${label ? `（第 ${label} 轮）` : ''}：${clip(tracker.goalObjective, 160)}`)
  if (counts.sourceWrites === 0 && tracker.stalledGoalRounds > 0) {
    lines.push(`连同本轮，已经连续 ${tracker.stalledGoalRounds + 1} 轮没有落地代码改动（只有测试、命令或文档）。`)
  }
  return lines
}

function enGoal(tracker) {
  if (tracker.turnIsGoal !== true) return []
  const lines = []
  const label = goalRoundLabel(tracker)
  const counts = effectiveActivity(tracker)
  if (tracker.goalObjective) lines.push(`Current objective${label ? ` (round ${label})` : ''}: ${clip(tracker.goalObjective, 160)}`)
  if (counts.sourceWrites === 0 && tracker.stalledGoalRounds > 0) {
    lines.push(`Including this one, ${tracker.stalledGoalRounds + 1} rounds in a row have delivered no code change (only tests, commands, or notes).`)
  }
  return lines
}

/** Unfinished todo list carried into the reminder (borrowed from Work Supervisor). */
function zhTodos(tracker) {
  const todos = Array.isArray(tracker.pendingTodos) ? tracker.pendingTodos : []
  if (todos.length === 0) return []
  const lines = ['未完成待办（从中挑一项现在就能推进的立即动手）：']
  for (const item of todos.slice(0, 8)) {
    const status = item.status === 'in_progress' || item.status === 'in-progress' ? '进行中' : '待开始'
    lines.push(`- [${status}] ${clip(item.content, 100)}`)
  }
  if (todos.length > 8) lines.push(`- ……另有 ${todos.length - 8} 项`)
  return lines
}

function enTodos(tracker) {
  const todos = Array.isArray(tracker.pendingTodos) ? tracker.pendingTodos : []
  if (todos.length === 0) return []
  const lines = ['Unfinished todo list (pick one item you can move forward now):']
  for (const item of todos.slice(0, 8)) {
    const status = item.status === 'in_progress' || item.status === 'in-progress' ? 'in progress' : 'pending'
    lines.push(`- [${status}] ${clip(item.content, 100)}`)
  }
  if (todos.length > 8) lines.push(`- …and ${todos.length - 8} more`)
  return lines
}

/** Quote the model's own stall wording so the next step cannot merely rephrase it (borrowed from Progress Nudge). */
function zhReplyExcerpt(tracker, stage) {
  const oneLine = (text) => clip(typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '', 220)
  const lines = []
  if (stage >= 2) {
    const previous = oneLine(tracker.lastNudgedText)
    const current = oneLine(tracker.lastAssistantText)
    if (previous) lines.push(`你上次被提醒前的收尾原话（节选）：${previous}`)
    if (current) lines.push(`这一次你仍然只说：${current}`)
    if (previous || current) lines.push('不要只换一种说法重复这些话；把“下一轮/后续/仍没解决”的事情现在做掉，或直接写出你实际改了什么。')
  } else {
    const current = oneLine(tracker.lastAssistantText)
    if (current) lines.push(`你刚才的收尾原话（节选）：${current}`, '这次不要复述它；直接做出可验证的改动。')
  }
  return lines
}

function enReplyExcerpt(tracker, stage) {
  const oneLine = (text) => clip(typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '', 220)
  const lines = []
  if (stage >= 2) {
    const previous = oneLine(tracker.lastNudgedText)
    const current = oneLine(tracker.lastAssistantText)
    if (previous) lines.push(`Your closing words before the previous reminder (excerpt): ${previous}`)
    if (current) lines.push(`This time you again only said: ${current}`)
    if (previous || current) lines.push('Do not just reword these sentences; do now what you put off to a later round, or state exactly what you changed.')
  } else {
    const current = oneLine(tracker.lastAssistantText)
    if (current) lines.push(`Your closing words just now (excerpt): ${current}`, 'Do not restate them this time; make a verifiable change.')
  }
  return lines
}

const ZH_BLOCKER = '确实做不到，就说明具体阻碍（缺少权限、工具不可用、信息只能由用户提供、必须用户决定、改动风险过大），只问最少的问题并附上推荐选项。'
const EN_BLOCKER = 'If you truly cannot do it, state the specific blocker (missing permission, unavailable tool, information only the user has, a decision that must be the user\'s, too risky a change) and ask only the minimum question, with your recommended option.'

function zhAct(stage, max, tracker, signals) {
  const stall = isStall(signals)
  const last = stage >= 2
  const lines = []
  if (last) {
    lines.push(stall
      ? `[Push 提醒 ${stage}/${max}，最后一次] 上次提醒后你仍然停在测试、分析或汇报上，没有落地真正的改动。`
      : `[Push 提醒 ${stage}/${max}，最后一次] 上一次提醒后你仍然停在说明、承诺或提问上，没有真正执行。`)
  } else if (!stall) {
    lines.push(`[Push 提醒 ${stage}/${max}] 你刚才停在了说明而不是交付上：把下一步留给用户、征求同意，或只承诺要做却没有动手。`)
  } else if (signals.includes('analysis_only')) {
    lines.push(`[Push 提醒 ${stage}/${max}] 这一轮停在了测试、调查和分析上，还没有落地真正的改动。`)
  } else if (signals.includes('open_problem')) {
    lines.push(`[Push 提醒 ${stage}/${max}] 你报告了没有解决的问题，但停在了汇报上。`)
  } else {
    lines.push(`[Push 提醒 ${stage}/${max}] 你把要做的事推到了后面，而这一轮还没有落地任何代码改动。`)
  }
  lines.push(zhObservation(tracker, stage))
  lines.push(...zhGoal(tracker))
  lines.push(...zhTodos(tracker))
  const causes = causeLine(signals, 'zh')
  if (causes) lines.push(causes)

  if (stall) {
    lines.push(...zhReplyExcerpt(tracker, stage))
    if (last) {
      lines.push(
        '这是最后一步，直接做出改动：',
        '- 用编辑工具改一处最关键、现在就能动手的代码或配置（不要只加测试、基准或更新进度文档），然后运行验证并报告实际结果。',
        '- 不要再复述分析或计划。如果你已经通过命令行完成了修改，直接说明改了什么并给出验证结果。',
        ZH_BLOCKER,
      )
    } else {
      lines.push(
        '测试和分析是中间步骤，不是交付。现在直接做：',
        '- 把已经发现的问题变成实际修复：改项目代码、配置或规则本身，而不是只增加测试、基准或更新进度文档。',
        '- 挑一个现在就能动手、影响最大的问题：先确认可回退（Git 分支/提交或备份），再修改并运行验证，报告实际结果。',
      )
      if (signals.includes('open_problem')) {
        lines.push('- 从你列出的问题里挑最关键、现在能动手的一个直接修复并验证；其余的逐条说明为什么现在不能修。只有确实需要用户决定或超出权限的才留给用户，并附上推荐选项。')
      }
      if (signals.includes('deferred_work')) {
        lines.push('- 把你说"下一轮再做"的事情现在就做掉，至少完成一个可验证的改动，而不是留给下一轮。')
      }
      lines.push(
        '- 如果你已经通过命令行完成了修改，直接说明改了什么并给出验证结果；如果文档或测试本身就是目标要求的交付物，或本轮确实只需调查，直接给出最终答复，不要为了显得努力而乱改。',
        ZH_BLOCKER,
      )
    }
    return lines.join('\n')
  }

  if (last) {
    lines.push(
      '这一步直接做：能用现有工具完成的，立即调用工具去做；不要再道歉、复述计划或说"我现在开始"。做完报告实际验证结果。',
      ZH_BLOCKER,
      '如果已经完成或用户只要建议，直接给简洁可信的最终答复。',
    )
    return lines.join('\n')
  }
  lines.push(
    '现在重新判断并直接推进：',
    '- 用户要的是结果时，用现有工具在这一步真正开始做。不要重复计划，也不要再问"需要我帮你吗"。',
    '- 动手前确保可回退（Git 分支/提交，或备份要改的文件），完成后实际验证并说明结果。',
    '- 指令模糊就按你认为最稳妥有效的方案执行，用一两句话说明假设和理由；只有不可逆、代价大或必须用户本人决定时才停下，给出带推荐的选项。',
    '- 如果用户只要解释/评审，或确实已完成，直接给出最终答复并说明依据，不要为了显得努力而乱改。',
  )
  return lines.join('\n')
}

function enAct(stage, max, tracker, signals) {
  const stall = isStall(signals)
  const last = stage >= 2
  const lines = []
  if (last) {
    lines.push(stall
      ? `[Push check ${stage}/${max} — final reminder] After the previous reminder you are still testing, analysing, or reporting instead of delivering a change.`
      : `[Push check ${stage}/${max} — final reminder] After the previous reminder you still stopped at explaining, promising, or asking instead of acting.`)
  } else if (!stall) {
    lines.push(`[Push check ${stage}/${max}] You stopped at explaining instead of delivering: leaving the next steps to the user, asking for permission, or promising to act without doing it.`)
  } else if (signals.includes('analysis_only')) {
    lines.push(`[Push check ${stage}/${max}] This turn stopped at testing, investigating, and analysing; nothing real has been changed yet.`)
  } else if (signals.includes('open_problem')) {
    lines.push(`[Push check ${stage}/${max}] You reported problems that are not solved, and stopped at the report.`)
  } else {
    lines.push(`[Push check ${stage}/${max}] You moved the work to later, and this turn has delivered no code change.`)
  }
  lines.push(enObservation(tracker, stage))
  lines.push(...enGoal(tracker))
  lines.push(...enTodos(tracker))
  const causes = causeLine(signals, 'en')
  if (causes) lines.push(causes)

  if (stall) {
    lines.push(...enReplyExcerpt(tracker, stage))
    if (last) {
      lines.push(
        'This is the last step: make the change now.',
        '- Use the editing tools on the single most important code or configuration change you can make right now (not another test, benchmark, or progress note), then run the verification and report what it actually showed.',
        '- Do not restate the analysis or the plan. If you already made the change through the command line, state exactly what changed and give the verification result.',
        EN_BLOCKER,
      )
    } else {
      lines.push(
        'Testing and analysis are intermediate steps, not delivery. Act now:',
        '- Turn what you found into an actual fix: change the project code, configuration, or rules themselves, instead of adding tests, benchmarks, or progress notes.',
        '- Pick the most important issue you can act on now: make sure you can roll back (a Git branch/commit or a backup), make the change, run the verification, and report the actual result.',
      )
      if (signals.includes('open_problem')) {
        lines.push('- Of the problems you listed, fix and verify the most important one you can act on now; for the rest, say one by one why they cannot be fixed now. Only what truly needs the user\'s decision or exceeds your permission is left to the user, with your recommended option.')
      }
      if (signals.includes('deferred_work')) {
        lines.push('- Do now what you said you would do "next round": complete at least one verifiable change instead of leaving it to the next round.')
      }
      lines.push(
        '- If you already made the change through the command line, state exactly what changed and give the verification result; if documents or tests are themselves the deliverable the objective asks for, or this round truly only needed investigation, give the final answer directly. Do not make unnecessary changes to look busy.',
        EN_BLOCKER,
      )
    }
    return lines.join('\n')
  }

  if (last) {
    lines.push(
      'Act in this step: if the next step can be done with the tools you have, call them now. Do not apologize, restate the plan, or say "I will start now"; report what you actually verified when done.',
      EN_BLOCKER,
      'If the task is already done or the user only wanted advice, give a concise, honest final answer.',
    )
    return lines.join('\n')
  }
  lines.push(
    'Reassess and move it forward now:',
    '- When the user asked for a result, start or continue doing it with your tools in this step. Do not restate the plan or ask "Would you like me to…?".',
    '- Make sure you can roll back first (a Git branch/commit, or backups of the files you will change). After acting, verify the result and report what you verified.',
    '- For a vague request, proceed with the approach you judge safest and most effective; state your assumption and reason in a sentence or two. Stop only for irreversible, costly, or personal decisions, then offer options with your recommendation first.',
    '- If the user only wanted an explanation or review, or the work is genuinely done, give your final answer with the evidence. Do not make unnecessary changes just to look busy.',
  )
  return lines.join('\n')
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
