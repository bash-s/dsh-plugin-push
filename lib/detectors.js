/**
 * Deterministic, dependency-free detectors used by the push decision.
 *
 * They are heuristics over the human instruction and the agent's final reply,
 * not a second language model. Each decision is explainable from the signals
 * it returns, and the system-prompt doctrine carries the general expectation
 * on every turn.
 */

const CJK_RE = /[\u3400-\u9fff]/

/** Whether text contains Chinese characters. */
export function hasCjk(text) {
  return typeof text === 'string' && CJK_RE.test(text)
}

/** Normalize raw text for matching. */
function clean(raw) {
  return typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').trim() : ''
}

/**
 * Blank out text that is shown as an example rather than said to the user:
 * fenced/inline code and quoted spans. Explanations that quote trigger phrases
 * ("it flags 'you can edit it yourself'") must not be mistaken for the model
 * itself deferring, hedging, or leaving work unfinished.
 */
export function stripExamples(raw) {
  let text = clean(raw)
  text = text.replace(/```[\s\S]*?```/g, ' ')
  text = text.replace(/`[^`\n]*`/g, ' ')
  text = text.replace(/“[^”]*”/g, ' ')
  text = text.replace(/"[^"\n]*"/g, ' ')
  text = text.replace(/「[^」]*」/g, ' ')
  text = text.replace(/『[^』]*』/g, ' ')
  text = text.replace(/‘[^’]*’/g, ' ')
  return text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

/** Count visible characters, ignoring whitespace, punctuation, and markdown symbols. */
export function visibleLength(text) {
  return clean(text).replace(/[\s\p{P}\p{S}]/gu, '').length
}

// ---------------------------------------------------------------------------
// Human intent classification
// ---------------------------------------------------------------------------

const CONTINUE_RE = /^(继续|继续吧|接着来|接着做|接着干|接着|开始|开始吧|动手吧|去做吧|去办吧|go ahead|go on|continue|keep going|carry on|proceed|do it|start|resume)[!！。.～~\s]*$/i

const SHORT_ACK_RE = /^(你好|您好|嗨|哈喽|嗨喽|hello|hi|hey|早上好|上午好|下午好|晚上好|早安|晚安|谢谢|感谢|多谢|thanks|thank you|thx|好的|好|好呀|好吧|嗯|嗯嗯|哦|哦哦|ok|okay|收到|明白了|知道了|了解了|懂了|行|可以|没问题|辛苦了|不客气|再见|拜拜|bye|goodbye|不用了|算了|没事了|没事|暂停|停下|stop|cancel|不要了|不用)[呀啊吧呢哦哈嘛～~了！!。.？?\s]*$/iu

/** Explicit requests for read-only advice, review, or explanations. */
const ONLY_INSPECT_PATTERNS = [
  /只(是|想|想要|需要|要)?(问|问问|了解|知道|咨询)/,
  /只(需要|要|想听|听|给|给我|出|要个)?(答案|解释|分析|建议|方案|评审|意见|说明|结论|回复|回答)/,
  /只(做|要)?(检查|看|看看|看下|看一下|分析|评审|审查|审阅|阅读|读|排查)(一下|下|一遍)?(就行|就好|即可)?/,
  /仅(做|要)?(检查|看|看看|分析|评审|审查|审阅|阅读|读|排查|了解|咨询)/,
  /只读/,
  /只(出|给|提供|说说)?(方案|思路|建议|计划)(就行|就好|即可|先|不要动手)?/,
  /(帮我|请)?(看|看看|看下|检查|分析|评审|审查|审阅|排查)(一下|下|一遍)?[^。！？!?\n]{0,30}(不要|别|无需|不用|不必)(修改|改动|改|动|编辑|写|执行|操作|提交|运行|安装|删除|重构|优化|修复)/,
]

/** Specific additional work that overrides a broad "don't touch" phrase. */
const ONLY_ACTION_RE = /只(改|修改|修|修复|写|创建|新建|添加|删除|移除|安装|配置|设置|优化|重构|更新|升级|运行|执行|测试|构建|部署|生成|转换|导出|备份|恢复|清理|提交|发布|压缩|替换|翻译|移动|复制|重命名|整理|合并|拆分)/

const NEGATION_ZH = /(不要|别|无需|不用|不必|不需要|禁止|勿|千万别)(再)?(帮我|帮忙)?(去)?(修改|改动|改|动|编辑|写|执行|操作|提交|运行|安装|删除|重构|优化|修复|触碰|部署|发布|处理)(代码|文件|项目|任何东西|任何文件|任何代码|任何内容|它|东西|环境|系统|仓库|源码|其他文件|其他代码|其他东西|其他内容)?(?=$|[，。,.!！;；\s])/

const POSITIVE_DO_BEFORE_RE = /(帮我|请|麻烦|把|需要你|你来|给我|修|改|修改|修复|做|写|创建|新建|添加|删除|移除|安装|配置|设置|优化|重构|更新|升级|运行|执行|测试|构建|部署|生成|转换|导出|备份|恢复|清理|提交|发布|压缩|替换|翻译|移动|复制|重命名|整理|合并|拆分|处理|实现|完成|解决|排查|检查|看看|看下|下载|上传)/

const DIRECT_ZH_RE = /(帮我|帮忙|替我|请你|麻烦你|你来|帮我把|帮我将|给我(?:做|改|写|创建|实现|安装|配置|生成|整理|检查|看看|修|处理|备份|恢复)|能不能帮|可不可以帮|可以帮|能否帮|能不能替|麻烦把|请把|请将|请(?:修|改|做|写|创建|新建|添加|删除|安装|配置|优化|重构|更新|运行|执行|测试|生成|转换|导出|备份|恢复|清理|提交|发布|检查|排查|分析|整理|处理|实现|完成|解决|修复|压缩|替换|翻译|移动|复制|重命名|看看|看下|下载|上传)|你来(?:做|改|修|写|创建|实现|执行|处理|完成|检查|测试|分析|看看)|由你来(?:做|改|修|写|创建|实现|执行|处理|完成))/

const POLITE_ZH_RE = /^(能不能|能否|可不可以|可以|能|你可以|你能|能麻烦你)?\s*(帮我|帮忙|替我)?\s*(修|改|修改|改一下|做|做一个|做个|写|写个|写一个|创建|新建|添加|删除|移除|安装|配置|优化|重构|更新|升级|运行|执行|测试|构建|部署|生成|转换|导出|备份|恢复|清理|提交|发布|检查|排查|整理|处理|实现|完成|解决|修复|还原|下载|上传|复制|移动|重命名|压缩|翻译|转换成?)(一下|下|一遍|个|一个)?.*(吗|嘛|么)?[?？。.!！\s]*$/

const DIRECT_EN_RE = /\b(help me|please help|i (want|need|would like) you to|can you|could you|would you|will you)\b[^.?!\n]{0,40}\b(fix|make|create|add|remove|update|implement|write|run|install|configure|check|debug|build|test|refactor|clean|generate|set up|setup|backup|back up|restore|convert|move|copy|delete|rename|open|download|upload|edit|modify|change|review|inspect|look at|find|search|organize|translate|compress|extract)\b/i

const NO_CHANGE_EN_RE = /\b(do not|don't|dont|never|no need to|without)\s+(modify|change|edit|write|touch|apply|execute|run|install|delete|fix)\b|\bread[-\s]?only\b|\b(just|only)\s+(want|need|asked for|for)?\s*(an?\s+)?(explanation|answer|advice|analysis|review|opinion|plan)\b|\b(just|only)\s+(give|show|tell|write|outline)\s+me\s+(an?\s+|the\s+)?(plan|advice|explanation|analysis|review|answer|options|suggestion)\b|\b(just|only)\s+(explain|explain it|review|analy[sz]e|inspect|read|tell me|answer|advise)\b|\bno\s+changes\b|\bplan only\b/i

const ONLY_ACTION_EN_RE = /\b(only|just)\s+(fix|modify|edit|update|change|refactor|rewrite|write|create|add|remove|delete|install|build|run|execute|translate|compress|back ?up)\b/i

const QUESTION_ZH_RE = /(怎么|如何|怎样|为什么|为何|什么是|是什么|啥是|什么意思|有什么区别|区别是|哪个好|有何(区别|不同|作用|意义|办法)|有什么(问题|区别|作用|不同|风险|办法|建议)|哪里(有问题|不对|错了)|是否|是不是|能不能解释|能不能讲|可以解释|解释一下|讲一下|说说|介绍一下|说一下|教教我|教我|该怎么办|怎么办|怎么会|可否解释|能否解释|吗\s*[？?]?\s*$|嘛\s*[？?]?\s*$|(?:要不要|需不需要|想不想)(?:我|让我))/

const QUESTION_EN_RE = /\b(what|why|how|which|who|when|where|whether)\b|^\s*(is|are|was|were|does|do|did|should|can|could|would)\s/i

const ADVICE_PREFIX_ZH_RE = /^(请|你|您)?\s*(解释|讲解|讲讲|讲一下|介绍一下|说说|说一下|分析一下|分析|总结|概述|科普|教我|给我讲讲|告诉我|描述|谈一谈|聊聊)/

const ADVICE_PREFIX_EN_RE = /^\s*(please\s+)?(explain|describe|summarize|summarise|tell me|review|analy[sz]e|compare|define|discuss|clarify|what|why|how|which|who|when|where|is|are|was|were|does|do|did|can|could|would|should)\b/i

/**
 * Decide whether a human instruction asks the agent to accomplish something
 * (as opposed to small talk or a pure knowledge/advice question).
 *
 * A false result suppresses dynamic nudges only; it never blocks tools.
 */
export function isActionableRequest(raw) {
  const text = clean(raw)
  if (text.length === 0) return false
  const compact = text.replace(/\s+/g, '')
  if (compact.length === 0) return false
  if (CONTINUE_RE.test(text)) return true
  if (SHORT_ACK_RE.test(text)) return false

  const onlyAction = ONLY_ACTION_RE.test(text) || ONLY_ACTION_EN_RE.test(text)
  if (!onlyAction) {
    if (ONLY_INSPECT_PATTERNS.some((pattern) => pattern.test(text))) return false
    const noChangeEn = NO_CHANGE_EN_RE.exec(text)
    if (noChangeEn !== null) {
      const before = text.slice(0, noChangeEn.index)
      return /(帮我|请你|麻烦|需要你|你来|给我|please|help me|i (want|need|would like) you to)/i.test(before)
    }
    const noChangeZh = NEGATION_ZH.exec(text)
    if (noChangeZh !== null) {
      const before = text.slice(0, noChangeZh.index)
      return /(帮我|请你|麻烦|需要你|你来|给我|请把|麻烦把)/.test(before) || POSITIVE_DO_BEFORE_RE.test(before)
    }
  }

  if (DIRECT_ZH_RE.test(text) || POLITE_ZH_RE.test(text)) return true
  if (DIRECT_EN_RE.test(text)) return true
  // An interrogative with no directive or polite request is a question for an
  // answer, even when it names a concrete version, tool, or environment.
  if (/[?？]\s*$/.test(text)) return false
  if (QUESTION_ZH_RE.test(text) || QUESTION_EN_RE.test(text)) return false
  if (ADVICE_PREFIX_ZH_RE.test(text) || ADVICE_PREFIX_EN_RE.test(text)) return false
  return true
}

// ---------------------------------------------------------------------------
// Deferral detection in the final reply
// ---------------------------------------------------------------------------

const OFFERS_TO_ACT_ZH = [
  /(?:如果|若|要是|如有|需要的话|有需要|需要时|随时)[^。！？!?\n]{0,24}(?:我|让我)(?:可以|能|来|就|再)?(?:帮你|为你|给你|替你)?(?:做|改|修改|修|处理|执行|继续|开始|动手|整理|备份|安装|写|创建|实现|运行|测试|配置)/,
  /(?:需要|要|让)(?:我|我来|让我)(?:帮你|为你|给你|替你)?(?:做|改|修改|修|处理|执行|继续|开始|动手|整理|备份|安装|写|创建|实现|运行|测试|配置)[^。！？!?\n]{0,10}(?:吗|嘛|么|不|呢)?[？?]?/,
  /(?:要不要|需不需要|想不想|是否需要我|需不需要我)(?:我|让我)?(?:帮你|为你|给你|替你|来|做|改|修改|继续|开始|动手)?/,
  /(?:要|用不用|用)我(?:帮你|替你|给你|来|去)?(?:做|改|修改|继续|开始|处理|执行)[^。！？!?\n]{0,8}(?:吗|嘛|么|不|呢)[？?]?/,
  /(?:你|您)(?:先)?(?:确认|同意|点头|说一声|发话|指示|回复)(?:后|之后|一下|了|完)?[，,、\s]*(?:我|我就|我再|我就可以|我马上|我来|我再帮你|我就会)(?:帮|替|给)?(?:你|您)?(?:做|改|修改|处理|执行|继续|开始|动手|删除|安装|修复|写|创建)/,
  /(?:如果|若)(?:你|您)(?:确认|同意|回复|说可以|说一声|告诉我|发话)[^。！？!?\n]{0,18}(?:我|我就|我再|然后我|之后我)(?:可以|能|就|马上)?(?:帮你|动手|开始|执行|修改|处理|继续|做|改)/,
  /(?:随时|需要时|需要的时候|何时)[^。！？!?\n]{0,8}(?:告诉我|跟我说|说一声|叫我)[^。！？!?\n]{0,12}(?:我|我就|我可以|就能|马上|来)(?:帮你|为你|给你|动手|开始|执行|修改|处理|继续|做|改|开始做)/,
  /(?:告诉我|说一声|发话|回我一句)[^。！？!?\n]{0,10}(?:我|我就|我便|我马上|我来)(?:可以|能|就)?(?:帮你|为你|给你)?(?:开始|动手|执行|修改|处理|继续|做|改|写|创建|安装)/,
  /(?:如需|如果需要|如有需要)[^。！？!?\n]{0,10}(?:请)?(?:随时)?(?:告诉我|说一声|跟我说)/,
]

const OFFERS_TO_ACT_EN_RE = /\b(if you(?:'d| would)? (?:like|want)|if you need(?: me)? to|would you like me to|do you want me to|should i|shall i|want me to|i can (?:do that|take care of (?:it|that)|handle (?:it|that)|finish (?:it|that)|continue|fix (?:it|that)|make (?:it|that)|write (?:it|that)|create (?:it|that)|run (?:it|that)|install (?:it|that)|set (?:it|that) up)(?: for you)?(?: if you (?:want|like))?|let me know if you(?:'d| would)? (?:like|want) me to|just (?:tell|say) (?:me )?(?:the word|so)|say the word|i(?:'m| am) (?:happy|glad|ready) to (?:help|do|finish|continue|take care of))\b/i

const TELLS_ZH = [
  /(?:你|您)(?:现在|接下来|随后|然后|先|只需要|只要|只需|直接)?(?:可以|可|就能|就可以|需要|要|应该|应当|得|必须|最好)(?:自己|手动|亲手)?(?:去)?(?:做|改|修改|修复|更新|替换|删除|移除|安装|配置|运行|执行|打开|编辑|创建|新建|添加|移动|复制|备份|部署|提交|重启|检查|调整|设置|关闭|验证|测试)(?:一下|下|一遍)?/,
  /(?:请|麻烦)(?:你|您)?(?:先|手动|自行)?(?:去)?(?:修改|改|修复|运行|执行|安装|配置|删除|更新|替换|创建|新建|添加|重启|打开|编辑|提交|备份|恢复|部署|压缩|移动|复制)(?:一下|下|一遍)?/,
  /(?:接下来|下一步|之后|然后|下面)(?:就)?(?:由|交给|轮到)?(?:你|您)(?:来|自己)?(?:做|改|修改|修复|运行|执行|安装|配置|删除|处理|检查|验证|测试|操作|完成|跟进|决定|选择)/,
  /(?:由|交给|轮到)(?:你|您)(?:来)?(?:做|改|修改|处理|执行|完成|决定|选择|跟进)/,
  /(?:你|您)(?:来|自己|亲自)(?:决定|选择|判断|定|确认)/,
  /(?:等|等待|静候)(?:你|您)(?:的)?(?:确认|回复|决定|指示|消息|选择)/,
]

const TELLS_EN_RE = /\b(?:you (?:can|could|should|may|will need to|need to|'ll need to|now need to|just need to)|next,? (?:you|please)|it(?:'s| is) your turn to|over to you|feel free to|go ahead and)\s+(?:\w+\s+){0,3}(?:run|execute|install|edit|modify|change|update|replace|create|add|delete|remove|open|configure|set up|back up|deploy|commit|restart|check|verify|test|fix|apply|copy|move|make|write|do|handle|complete|finish|decide|choose)\b|\bplease\s+(?:run|execute|install|edit|modify|change|update|replace|create|add|delete|remove|configure|set up|back up|deploy|commit|restart|check|verify|test|apply|copy|move|do|handle|complete|finish)\b/i

const COMPLETION_CLAIM_RE = /(已经?(?:完成|修复|解决|改好|做好|搞定|验证通过|测试通过|更新完成|修改完成|创建完成|安装完成)|完成了|搞定了|改好了|做好了|测试通过|全部通过|全部完成|已通过)|\b(?:i(?:'ve| have) (?:completed|finished|fixed|implemented|updated|created|verified|tested)|all done|all set|it(?:'s| is) done|tests? pass(?:ed)?|verified)\b/i

const OPTIONAL_SUGGESTION_RE = /(?:可以|可|欢迎|不妨|建议|随时|try|can|could|may|feel free|welcome)/i
const VERIFY_OR_VIEW_RE = /(?:打开|查看|访问|刷新|试用|浏览|运行|执行|测试|验证|检查|open|view|visit|refresh|run|execute|test|verify|check|try)/i

/** A completion claim next to one of these means the work is only partly done. */
const PARTIAL_MARKER_RE = /(?:只(?:是|完成|修|改|做|处理|实现)?了?(?:一部分|部分|半个|一半)|仅(?:完成|修|改|做|处理|实现)?了?(?:一部分|部分)|一部分|部分(?:完成|修复|实现|处理|解决)|一半|还需要|仍需|尚未|还没|未完成|没做完|未做完|未完待续|剩下的|剩余的|其余的|其余|接下来|下一步|继续|后续|还有待|另外(?:需要|有|还有)|待办|TODO|FIXME|未做|待做|待实现|待处理|没有完成|\bpartial(?:ly)?\b|\bsome of\b|\bnot all\b|\bremaining\b|\bstill (?:need|needs|have|has|left)\b|\bcontinue\b|\bnext step\b|\bhalf\b|\byet to\b|\bunfinished\b)/i

const PROMISE_ZH_RE = /(我现在就|我马上|我这就|我立刻|我立即|接下来我(?:会|将|要)|我现在开始|我这就开始|我开始动手|我马上动手|开始动手吧|这就去办|我这就去|我(?:会|将)立即|我(?:会|将)马上|我(?:会|将)(?:帮你|为你|给你)?(?:做|改|修改|修复|写|创建|安装|处理|执行|检查|整理|实现|完成|配置|运行|测试|备份|继续)|我(?:现在)?(?:去|来)(?:做|改|修改|修复|执行|处理|开始))/

const PROMISE_EN_RE = /\b(i(?:'ll| will) (?:now |go ahead and |just )?(?:fix|make|create|add|update|implement|write|run|install|configure|check|debug|build|test|refactor|set up|do|handle|start|begin|work on|take care of|finish|continue)|i(?:'m| am) (?:going|about) to (?:fix|make|create|add|update|implement|write|run|install|configure|check|debug|build|test|refactor|do|handle|start|begin|work on|finish|continue)|let me (?:fix|make|create|add|update|implement|write|run|install|configure|check|debug|build|test|refactor|do|handle|start|begin|work on|finish|continue)|i(?:'m| am) on it|working on it now|i will start (?:right now|immediately)|i(?:'m| am) starting (?:now|right away))\b/i

/** Headings that introduce a plan. Change lists ("改动清单") are left out: delivered work is reported that way too. */
const PLAN_HEADING_RE = /(?:(?:修改|修复|改动|实施|操作|解决|处理|部署|安装|迁移|升级)(?:方案|步骤|计划|流程))|(?:(?:执行计划|行动计划|实施方案|下一步计划|接下来要做的))/

const NUMBERED_STEP_RE = /^\s*(?:\d{1,2}[.、)]|[一二三四五六七八九十]+[、.])\s*/gm
const NUMBERED_START_RE = /^\s*(?:\d{1,2}[.、)]|[一二三四五六七八九十]+[、.])/

/** Whether the reply is only a plan/step list rather than a report of work. */
export function looksLikePlanOnly(text) {
  const cleaned = clean(text)
  if (cleaned.length === 0) return false
  if (PLAN_HEADING_RE.test(cleaned)) return true
  const steps = cleaned.match(NUMBERED_STEP_RE) ?? []
  return steps.length >= 3 && NUMBERED_START_RE.test(cleaned)
}

/** Split into sentence-ish units for context checks. */
function sentencesOf(text) {
  return text.split(/[。！？!?]\s*|\n+/).map((part) => part.trim()).filter(Boolean)
}

/**
 * Detect deferral signals in the final assistant text.
 *
 * @param {string} raw final assistant text.
 * @param {{ writeCalls?: number, actionCalls?: number, completed?: boolean }} [options] file
 *   edits this turn (`writeCalls`); `actionCalls` is the older, coarser count
 *   and is only read when `writeCalls` is absent. `completed` says the reply
 *   already claims the requested change, which can happen with no file edit.
 * @returns {string[]} unique signal ids: offers_to_act, hands_work_to_user,
 *   promise_without_action, plan_only.
 */
export function detectDeferral(raw, options = {}) {
  // Quoted spans and code are examples or references, not the agent's own stance.
  const text = stripExamples(raw)
  const signals = []
  if (text.length === 0) return signals
  const add = (signal) => {
    if (!signals.includes(signal)) signals.push(signal)
  }
  // Only a delivered change makes a following offer an optional extra. Running
  // tests or commands proves something, but the offered work is still undone.
  const delivered = Number.isFinite(options.writeCalls)
    ? options.writeCalls > 0
    : Number.isFinite(options.actionCalls) && options.actionCalls > 0
  // Real work plus an unqualified completion claim makes a following offer an
  // optional extra, not a deferral. Offers that continue/remaining work still
  // count because PARTIAL_MARKER_RE disqualifies the completion claim.
  const fullCompletion = delivered && COMPLETION_CLAIM_RE.test(text) && !PARTIAL_MARKER_RE.test(text)

  if (!fullCompletion && (OFFERS_TO_ACT_ZH.some((pattern) => pattern.test(text)) || OFFERS_TO_ACT_EN_RE.test(text))) add('offers_to_act')

  let hands = false
  let justCompleted = false
  for (const sentence of sentencesOf(text)) {
    const completed = COMPLETION_CLAIM_RE.test(sentence)
    let handoff = ''
    for (const pattern of TELLS_ZH) {
      const match = pattern.exec(sentence)
      if (match !== null) {
        handoff = match[0]
        break
      }
    }
    if (handoff.length === 0) {
      const match = TELLS_EN_RE.exec(sentence)
      if (match !== null) handoff = match[0]
    }
    if (handoff.length > 0) {
      // "已完成，你可以打开页面查看" is a helpful aftercare hint, not a handoff.
      if ((completed || justCompleted) && VERIFY_OR_VIEW_RE.test(handoff) && OPTIONAL_SUGGESTION_RE.test(sentence) && !/(请你|麻烦你|由你|需要你|你得|必须由你|your turn to|over to you)/.test(sentence)) {
        justCompleted = false
        continue
      }
      hands = true
      break
    }
    justCompleted = completed
  }
  if (hands) add('hands_work_to_user')

  // A promise to verify, test, or continue is exactly the stop-before-finishing
  // case Push exists for, so it stays a signal even after a completion claim.
  if (PROMISE_ZH_RE.test(text) || PROMISE_EN_RE.test(text)) add('promise_without_action')

  if (!delivered && options.completed !== true && looksLikePlanOnly(text)) add('plan_only')

  return signals
}

// ---------------------------------------------------------------------------
// Risk detection for the final review after real work
// ---------------------------------------------------------------------------

const UNFINISHED_RE = /(?:\b(?:TODO|FIXME)\b|尚未完成|还没(?:有)?完成|未完成|没有完成|只完成了?一部分|仅完成了?部分|还没有(?:做|改|修|实现|处理|验证|测试)|暂时(?:只|仅)|待实现|待完善|待处理|未实现|尚未实现|没(?:有)?做完|未做完|not (?:yet )?(?:finished|complete|completed|done|implemented)|incomplete|partially (?:done|implemented|complete|completed)|still (?:need|needs|have) to|remaining (?:work|steps|tasks)|left (?:to|for) (?:do|you))/i

const UNFINISHED_GLOBAL_RE = new RegExp(UNFINISHED_RE.source, 'gi')

/** Whether the reply actually claims unfinished work, ignoring negated mentions ("no remaining tasks"). */
function hasUnfinishedClaim(text) {
  UNFINISHED_GLOBAL_RE.lastIndex = 0
  let match
  while ((match = UNFINISHED_GLOBAL_RE.exec(text)) !== null) {
    const start = match.index
    const end = start + match[0].length
    const before = text.slice(Math.max(0, start - 40), start)
    const after = text.slice(end, end + 16)
    if (/(?:没有|没留|不留|不存在|无|已清(?:除|零)|已解决|已补全|已处理完|清零|不再有)[^。！？\n]{0,16}$/.test(before)) continue
    if (/\b(?:no|zero|without|not any)\b[^.!?\n]{0,40}$/i.test(before)) continue
    if (/^\s*[:：-]?\s*(?:none\b|0\b|已清空|已清零|无|没有|已解决|已全部完成)/i.test(after)) continue
    return true
  }
  return false
}

const OVERCLAIM_HEDGE_ZH_RE = /(应该是?(?:可以|能)?(?:没问题|没问题了|行了|好了|会好)|应该是?(?:可以|能)(?:直接|正常|顺利|基本|稳定)?(?:工作|运行|用|通过|成功|解决|修好)|应该是?(?:可以|能)(?=[。！!，,\s]|$)|应该没啥问题|按理说|估计(?:没问题|可以|能)|大概(?:没问题|可以|能)|可能(?:会|有|还|存在)(?:问题|风险|错误|失败|遗漏|需要)|似乎|好像(?:可以|没问题|能))/

const HEDGE_ZH_RE = /(应该是?(?:可以|能)?(?:没问题|没问题了|行了|好了|会好)|应该是?(?:可以|能)(?:直接|正常|顺利|基本|稳定)?(?:工作|运行|用|通过|成功|解决|修好)|应该是?(?:可以|能)(?=[。！!，,\s]|$)|应该没啥问题|按理说|估计(?:没问题|可以|能)|大概(?:没问题|可以|能)|可能(?:会|有|还|存在)(?:问题|风险|错误|失败|遗漏|需要)|似乎|好像(?:可以|没问题|能)|尚未(?:验证|测试|运行|确认|检查)|没有(?:实际)?(?:运行|去)?(?:测试|验证|检查)|没有确认(?:过)?(?:修复|改动|结果|是否|能否|问题|方案|通过|成功)|未(?:测试|验证|确认|检查)|未运行(?:测试|验证|检查|回归|冒烟|用例|测试套件)|没法(?:运行|测试|验证|确认|检查)|无法(?:运行|测试|验证|确认|检查)|没能(?:运行|测试|验证|确认|检查)|(?:未|没)(?:做|进行)(?:过)?(?:测试|验证)|没法确认|无法确认|不确定(?!性|因素|分析|估计|量化|传播)(?:是否|能不能|是不是)?|还没验证|还没测试)/

const HEDGE_EN_RE = /\b(should (?:work|be fine|be ok|be okay|be good)|probably (?:works?|fine|ok|okay)|untested|not (?:been )?tested|not verified|unverified|haven'?t (?:run|tested|verified|checked|been able to (?:run|test|verify))|didn'?t (?:run|test|verify|check)|couldn'?t (?:run|test|verify|check)|not yet (?:verified|tested|run|checked)|might (?:work|have|need|cause|not)|may (?:have|need|cause|not)|presumably|i assume|assuming (?:it|this) works?|should be (?:fine|ok|okay|good|correct))\b/i

const OVERCLAIM_HEDGE_EN_RE = /\b(should (?:work|be fine|be ok|be okay|be good)|probably (?:works?|fine|ok|okay)|might (?:work|have|need|cause|not)|may (?:have|need|cause|not)|presumably|i assume|assuming (?:it|this) works?|should be (?:fine|ok|okay|good|correct))\b/i

/**
 * Detect final-reply risks that warrant a review nudge after the agent acted.
 *
 * @param {string} raw final assistant text.
 * @returns {string[]} unique risk ids: unfinished, hedge, terse.
 */
export function detectRisks(raw) {
  const text = stripExamples(raw)
  const risks = []
  if (text.length === 0) return risks
  if (hasUnfinishedClaim(text)) risks.push('unfinished')
  if (HEDGE_ZH_RE.test(text) || HEDGE_EN_RE.test(text)) risks.push('hedge')
  // Terseness uses the delivered reply, not the stripped text: a complete code-only answer is not terse.
  if (visibleLength(raw) < 32) risks.push('terse')
  return risks
}

/** Whether the reply asserts that something probably works without having verified it. */
export function hasUnverifiedAssertion(raw) {
  const text = stripExamples(raw)
  if (text.length === 0) return false
  return OVERCLAIM_HEDGE_ZH_RE.test(text) || OVERCLAIM_HEDGE_EN_RE.test(text)
}

// ---------------------------------------------------------------------------
// Requests that ask for a change, and stalls on them
// ---------------------------------------------------------------------------

/** Change verbs that ask for something to be made different, whatever else the instruction says. */
const STRONG_CHANGE_ZH_RE = /(修复|修正|修好|修掉|修一下|解决|实现|重构|重写|优化|改进|改善|增强|改造|迁移|合并|拆分|调试|替换|换成|删除|移除|清除|清理)/
const STRONG_CHANGE_EN_RE = /\b(?:fix(?:es|ed|ing)?|solve|resolv(?:e|es|ed|ing)|implement(?:s|ed|ing)?|refactor(?:s|ed|ing)?|rewrit(?:e|es|ing)|optimi[sz]\w*|improv\w+|enhanc\w+|migrat\w+|debug|replac\w+|remov\w+|delet\w+|clean(?:ed|up)?|clear(?:ed)?)\b/i
/** Other change verbs. On their own they often name a thing rather than ask for it ("服务器配置如图"). */
const WEAK_CHANGE_ZH_RE = /(完成|改动|修改|更改|改一下|改成|改为|改好|新建|创建|搭建|构建|建立|生成|编写|写一个|写个|写一份|写好|写出|做出|添加|增加|加入|安装|卸载|(?:配置|设置)(?:一下|好|上|成|为|完)|更新|升级|部署|发布|提交|上传|覆盖|恢复|还原|适配|移植|集成|接入|支持|处理掉|搞定|做成|做好|落实|补上|加上|去掉|让[^。！？!?\n]{0,16}(?:更好|更快|更稳|更强|更简单|更可靠))/
const WEAK_CHANGE_EN_RE = /\b(?:complete|chang(?:e|es|ing)|modif(?:y|ies|ying)|updat(?:e|es|ing)|upgrad\w+|creat(?:e|es|ing)|build(?:s|ing)?|mak(?:e|es|ing)|writ(?:e|es|ing)|generat\w+|add|install\w*|configur\w+|set up|setup|deploy\w*|releas\w+|commit\w*|integrat\w+|support|boost|increas\w+|reduc\w+|speed up|finish(?:ed|ing)?)\b/i
/** Open-ended improvement verbs need a concrete quality/performance object. */
const IMPROVEMENT_ZH_RE = /(?:提高|提升|拉高|调高|放大|降低|减少|缩减|削减|压低|缩短|加快|加速|增强|强化|打磨|完善)[^。！？!?\n]{1,28}(?:准确率|精度|准确度|质量|通过率|成功率|召回率|性能|速度|吞吐|效率|稳定性|可靠性|健壮性|可用性|显存|内存|占用|功耗|延迟|耗时|成本|分数|成绩|表现|体验|覆盖率|benchmark|score|rank)|\b(?:improve|increase|raise|boost|reduce|lower|decrease|cut|speed up|optimi[sz]e|enhance|strengthen)\b[^.!?\n]{0,30}\b(?:accuracy|precision|quality|pass rate|performance|speed|latency|memory|usage|cost|score|benchmark|reliability|coverage|throughput)\b/i
/** "Make X more reliable / faster" — the object is named before the comparative. */
const MAKE_BETTER_ZH_RE = /(?:把|让|使)[^。！？!?\n]{1,28}(?:做得|变得|保持)?更(?:可靠|稳定|准确|精确|快|高效|省|小|简单|健壮|安全|强|好|实用|易用)/
/** Goal wording that explicitly asks only for a conclusion rather than a change. */
const CONCLUSION_GOAL_RE = /(?:调研|研究|调查|评估|评测|评价|对比|比较|汇总|总结|监控|观察|解释|说明|分析|汇报|报告|梳理|列出|盘点|审查|评审|review|research|survey|evaluate|assess|compare|summari[sz]e|summary|monitor|observe|explain|analy[sz]e|report|investigat)/i
const RETRACT_ZH_RE = /(?:算了|不改了|不修了|不做了|放弃了|保持现状|维持现状|不用改了|别再改|撤销|撤回)/
const RETRACT_EN_RE = /\b(?:never mind|drop it|leave it as is|no changes needed|don't change anything)\b/i
/** A stop or hold: the instruction asks for less action, not more. Past statements ("进程被你停止了") are not commands. */
const STOP_ZH_RE = /(?:^|[，,。！!？?\s])(?:先|请|马上|赶紧|立刻)?(?:停止|停下|暂停|中止|终止|取消|先不|别再|别动|暂不|不许|禁止|先别)(?!了|过|后|之后|的|以|时)(?:继续|安装|下载|运行|执行|生成|做|动|改|修复|修改|优化|重构|改进|分析|检查|评估|隔离|部署|提交|删除|创建|写|处理|测试|报告|上传|启动|折腾|搞|弄|来|去|再|吧|！|!|。|\s|$)|(?:^|[，,。！!？?\s])(?:先|请|暂时|暂|现在)?(?:不要|不用)(?:再)?(?:继续|安装|下载|运行|执行|生成|做|动|改|修复|修改|优化|重构|改进|分析|检查|评估|隔离|部署|提交|删除|创建|写|处理|测试|报告|上传|启动|折腾|搞|弄)/
const STOP_EN_RE = /\b(?:stop|cancel|pause|abort|hold off|never mind)\b|\b(?:don't|do not)\s+(?:install|download|run|execute|generate|continue|deploy|commit|delete|create|write|build|start|touch|change|modify|fix|make|do|isolate|report)\b/i
/** An instruction that reads as a question or a request for judgement. */
const ASKING_ZH_RE = /(?:到底|究竟|还是[^。！？!?\n]{0,30}还是|有没有|哪(?:个|种|些|款|一项)|什么|怎么|怎样|如何|为什么|为何|是否|是不是|建议|看法|意见|思路|方向)/
const ASKING_EN_RE = /\b(?:should (?:i|we|you)|which|what|why|how|whether|is it|are we|do you|would you|any (?:other )?(?:advice|suggestions?|recommendations?|ideas?)|your (?:thoughts|opinion|take)|or\b[^.!?]{0,40}\bor\b)\b/i
/** Verbs that ask for understanding rather than a change. */
const ADVICE_ZH_SOURCE = '解释|讲解|讲一下|讲讲|说明|介绍|总结|概述|概括|汇总|分析|评估|评价|评审|审查|审阅|评论|对比|比较|翻译|告诉我|说说|阐述|描述|回答|指出|列出|梳理|调研|搜集|收集|查找|搜索|搜一下|找一下|查阅|查看|看一下|查一下|查询|核对|检查|汇报|等待|盯|监控|观察'
const ADVICE_EN_SOURCE = 'explain|describe|summarize|summarise|outline|analy[sz]e|assess|evaluate|review|critique|compare|tell me|list|report|research|find|search|look(?: up| into)?|check|verify|translate|recommend|wait|monitor|watch'
const ADVICE_ZH_RE = new RegExp(ADVICE_ZH_SOURCE)
const ADVICE_EN_RE = new RegExp(`\\b(?:${ADVICE_EN_SOURCE})\\b`, 'i')
/** Markers that turn an instruction into a command to act. */
const DIRECTIVE_ZH_RE = /(帮我|帮忙|替我|请你|请把|请将|麻烦|给我|你来|你把|需要你|直接|立刻|马上|开始|动手|去做|搞定|处理掉|继续|^把)/g
const DIRECTIVE_EN_RE = /\b(please|pls|can you|could you|would you|help me|i want you to|i need you to|let's|lets|go ahead|just|make sure)\b/gi
/** An advice verb right after a directive marker: "帮我查看" asks for a look, not a change. */
const ADVICE_AFTER_ZH_RE = new RegExp(`^[\\u3400-\\u9fff]{0,2}(?:${ADVICE_ZH_SOURCE})`)
const ADVICE_AFTER_EN_RE = new RegExp(`^\\s*(?:\\w+\\s+){0,2}(?:${ADVICE_EN_SOURCE})\\b`, 'i')

/** Whether a directive marker commands a change rather than an explanation or a check. */
function hasChangeDirective(text) {
  for (const [markers, adviceAfter] of [[DIRECTIVE_ZH_RE, ADVICE_AFTER_ZH_RE], [DIRECTIVE_EN_RE, ADVICE_AFTER_EN_RE]]) {
    markers.lastIndex = 0
    let match
    while ((match = markers.exec(text)) !== null) {
      if (!adviceAfter.test(text.slice(markers.lastIndex, markers.lastIndex + 24))) return true
    }
  }
  return false
}

/**
 * Whether an instruction asks for something to be made different, as opposed
 * to being explained, checked, stopped, or reported on.
 *
 * @param {string} raw
 * @returns {boolean}
 */
export function isChangeRequest(raw) {
  const text = clean(raw)
  if (text.length === 0) return false
  if (STOP_ZH_RE.test(text) || STOP_EN_RE.test(text)) return false
  const improvement = IMPROVEMENT_ZH_RE.test(text) || MAKE_BETTER_ZH_RE.test(text)
  const strong = STRONG_CHANGE_ZH_RE.test(text) || STRONG_CHANGE_EN_RE.test(text) || improvement
  const weak = WEAK_CHANGE_ZH_RE.test(text) || WEAK_CHANGE_EN_RE.test(text)
  if (!strong && !weak) return false
  // A question about how to proceed wants an answer; a bare "配置" next to an
  // explanation verb wants the explanation. A command to act overrides both.
  const directed = hasChangeDirective(text)
  if (!directed && (ASKING_ZH_RE.test(text) || ASKING_EN_RE.test(text))) return false
  if (!strong && !directed && (ADVICE_ZH_RE.test(text) || ADVICE_EN_RE.test(text))) return false
  return true
}

/**
 * Whether a goal round asks for a change. Inside `/goal` a concrete objective
 * defaults to "make something better" unless it explicitly asks only for a
 * conclusion, a stop/retraction, or a pure question.
 */
export function isGoalChangeRequest(raw) {
  const text = clean(raw)
  if (text.length === 0) return false
  if (RETRACT_ZH_RE.test(text) || RETRACT_EN_RE.test(text) || STOP_ZH_RE.test(text) || STOP_EN_RE.test(text)) return false
  if (ONLY_INSPECT_PATTERNS.some((pattern) => pattern.test(text)) || NO_CHANGE_EN_RE.test(text)) return false
  if (isChangeRequest(text)) return true
  if (!isActionableRequest(text)) return false
  if (CONCLUSION_GOAL_RE.test(text)) return false
  return true
}

/** Request verbs whose completion a reply may honestly claim without any file edit. */
const CHANGE_VERB_ZH = [
  '重新安装', '安装', '修复', '修正', '修好', '修掉', '解决', '实现', '重构', '重写', '新建', '创建', '搭建', '构建', '建立', '生成', '编写',
  '写出', '写好', '删除', '移除', '配置', '更新', '升级', '迁移', '合并', '拆分', '部署', '发布', '提交', '上传', '替换', '清除', '清理', '恢复',
  '还原', '优化', '改进', '改善', '落实', '适配', '移植', '集成', '接入', '添加', '增加', '加入', '补上', '加上', '去掉', '做成', '做好', '搞定',
]
/** A rate is not a result: "修复完成率 30%" does not claim the fix is done. */
const NOT_A_RATE = '(?![率度数])'
const DONE_ZH = `(?:了|完成|好了|完毕|并生效|生效|到位|上线)${NOT_A_RATE}`
const SUCCEEDED_ZH = `(?:成功|通过)${NOT_A_RATE}`
/** Verbs that are naturally reported with "succeeded" rather than "done". */
const SUCCEED_VERB_ZH = new Set(['安装', '重新安装', '部署', '发布', '构建', '迁移', '提交', '创建', '生成', '配置', '上传', '清除', '清理'])
/** Verbs whose result is a thing moved into place: "已部署到…", "完整部署到…". */
const DIRECTIONAL_ZH_RE = /(部署|安装|迁移|移动|复制|写入|发布|同步|恢复|导入|导出)(?:到|至|进|入|完|好)(?![率度数])/g
/** The same words in the future tense promise the move instead of claiming it: "通过后我会把成品部署到…". */
const FUTURE_BEFORE_ZH_RE = /(?:我会|我将|将会|会|将|打算|计划|准备|要|可以|就能|再|然后|之后|后再)[^。！？!?\n]{0,14}$/

/** Whether a thing was moved into place, in the past tense. */
function hasDirectionalClaim(text) {
  DIRECTIONAL_ZH_RE.lastIndex = 0
  let match
  while ((match = DIRECTIONAL_ZH_RE.exec(text)) !== null) {
    if (!FUTURE_BEFORE_ZH_RE.test(text.slice(Math.max(0, match.index - 16), match.index))) return true
  }
  return false
}

/** English request verbs paired with the past forms that claim them done. */
const CHANGE_VERB_EN = [
  [/install/i, /\b(?:re)?installed\b|\binstallation (?:completed|succeeded|is complete)\b|\binstall(?:ed)? and (?:enabled|active|working)\b/],
  [/fix|patch|correct/i, /\b(?:fixed|patched|corrected)\b|\bfix (?:is|was|has been) (?:applied|in place|done)\b/],
  [/solve|resolve/i, /\b(?:solved|resolved)\b/],
  [/implement/i, /\bimplemented\b/],
  [/refactor|rewrit/i, /\b(?:refactored|rewritten|rewrote)\b/],
  [/creat|build|set up|setup/i, /\b(?:created|built|generated)\b/],
  [/write/i, /\b(?:wrote|written)\b/],
  [/remov|delet|clean/i, /\b(?:removed|deleted|cleaned|cleared)\b/],
  [/configur/i, /\bconfigured\b/],
  [/updat/i, /\bupdated\b/],
  [/upgrad/i, /\bupgraded\b/],
  [/migrat/i, /\bmigrated\b/],
  [/deploy/i, /\bdeployed\b/],
  [/commit/i, /\bcommitted\b/],
  [/replac/i, /\breplaced\b/],
  [/restor|revert/i, /\b(?:restored|reverted)\b/],
  [/optimi[sz]|improv|enhanc/i, /\b(?:optimized|optimised|improved|enhanced)\b/],
]

/** A completed change, claimed in the reply's own words rather than the request's. */
const NOT_A_NOTE = '(?![^。！？!?\n]{0,6}(?:文档|进度|记录|笔记|日志|README|notes|progress))'
const FIX_CLAIM_ZH_RE = new RegExp(
  `(?:已|都已|均已)(?:经)?(?:修复|修好|解决|改好|改正|修正|实现|落实|写进${NOT_A_NOTE}|提交(?!记录)|改用|替换|覆盖|撤下|移除|清除|清理|恢复|还原|回滚|重装|重新(?:安装|部署|转换|导入|生成|构建|编译)|安装|部署|同步|导入|导出|迁移|合并|应用|启用|禁用|调整|改为|改成|更新${NOT_A_NOTE})`
  + '|修复了|解决了|改好了|修好了|落实了|实现了|替换了|清除了|清理了|删除了|移除了|更新了|升级了|部署了|安装了|迁移了|重构了|优化了|改进了|改成了|改为了'
  + '|(?:完成|做完)了?(?:修复|实现|改造|重构|迁移|适配|部署|安装|替换|更新|修改|清理|清除)'
  + `|已(?:把|将)[^。！？!?\n]{0,40}(?:修复|解决|实现|落实|写进${NOT_A_NOTE}|改成|改为|改掉|替换为|替换成|换成|加入|添加|删除|移除|清除|清理|恢复|更新${NOT_A_NOTE})`
  + '|提交为|已提交|改进了|优化了'
  + '|新增了?(?:一?[个条项组套]|[^。！？!?\n]{0,6}?)(?:规则|校验|检查|功能|选项|参数|命令|逻辑)(?![率度数])',
)
const FIX_CLAIM_EN_RE = /\b(?:i|we|i've|we've|i have|we have|has been|have been)\s+(?:have\s+)?(?:fixed|resolved|solved|implemented|patched|corrected|repaired|refactored|rewritten|rewrote|replaced|added|updated|changed|modified|removed|cleared|cleaned|landed|shipped|committed)\b|\b(?:fix|patch|change|update) (?:is|was|has been) (?:now )?(?:applied|committed|landed|in place|done)\b|\bnow (?:passes|works|fixed|resolved|passing)\b/

/** Requests to fix code specifically: a test written for them is support, not delivery. */
const CODE_FIX_ZH_RE = /(修复|修正|修好|修掉|解决|实现|重构|重写|优化|改进| bug|bug|缺陷|报错|崩溃|失败|不工作|不能用)/
const CODE_FIX_EN_RE = /\b(fix|solve|resolve|implement|refactor|rewrite|optimi[sz]|improv|bug|crash(?:es)?|fail(?:s|ing|ure)?|broken|does not work|doesn't work)\b/i

/** The reply advises against the requested change, which answers the request. */
const DECLINE_ZH_RE = /(?:不需要|不必|没必要|不建议|不应该|无需|不该|不能)(?:再)?(?:去)?(?:安装|修改|修复|解决|改动|改|实现|添加|增加|删除|移除|更新|升级|替换|部署|配置|设置|重构|优化|动手|处理|折腾)/
const DECLINE_EN_RE = /\b(?:no need to|not necessary to|does not need to|doesn't need to|do not need to|don't need to|should not|shouldn't|not worth|would not recommend|wouldn't recommend|do not recommend|don't recommend|is not needed|are not needed)\b[^.!?\n]{0,40}\b(?:install|change|modify|fix|add|remove|delete|update|upgrade|replace|deploy|configure|refactor|optimize|do it|apply|touch)\b/i

/**
 * Whether the reply claims the very change the request named, which can happen
 * with no file edit at all (an install, a revert, a change made through a
 * script). Investigating verbs are excluded: "the tests ran" never completes
 * a request to fix what they found.
 *
 * @param {string} raw final assistant text, already stripped of examples.
 * @param {string} humanText the instruction.
 * @returns {boolean}
 */
export function claimsRequestedWork(raw, humanText) {
  const text = clean(raw)
  const request = clean(humanText)
  if (text.length === 0 || request.length === 0) return false
  if (FIX_CLAIM_ZH_RE.test(text) || FIX_CLAIM_EN_RE.test(text) || hasDirectionalClaim(text)) return true
  for (const verb of CHANGE_VERB_ZH) {
    if (!request.includes(verb)) continue
    const suffix = SUCCEED_VERB_ZH.has(verb) ? `${DONE_ZH}|${SUCCEEDED_ZH}` : DONE_ZH
    if (new RegExp(`(?:已经?|都已|重新)${verb}(?![率度数]|的(?:仅|只有|比例|数量|个数))|${verb}(?:${suffix})`).test(text)) return true
  }
  for (const [requestVerb, claim] of CHANGE_VERB_EN) {
    if (requestVerb.test(request) && claim.test(text)) return true
  }
  return false
}

/** Whether the reply argues that the requested change should not be made. */
export function declinesChange(raw) {
  const text = stripExamples(raw)
  return text.length > 0 && (DECLINE_ZH_RE.test(text) || DECLINE_EN_RE.test(text))
}

/** Whether a change request targets code, so tests and notes cannot stand in for the fix. */
export function isCodeFixRequest(raw) {
  const text = clean(raw)
  return CODE_FIX_ZH_RE.test(text) || CODE_FIX_EN_RE.test(text)
}

// ---------------------------------------------------------------------------
// What kind of deliverable the request asks for
// ---------------------------------------------------------------------------

/** Requests whose deliverable is documentation rather than the code change itself. */
const DOC_DELIVERABLE_RE = /(?:写|编写|撰写|生成|整理|总结|产出|输出|更新|修改|重写|润色|翻译|完善|补充|修订|修复|修正)[^。！？!?\n]{0,16}(?:文档|报告|总结|方案|指南|导读|说明|笔记|简历|文章|论文|清单|README|AGENTS(?:\.md)?|CHANGELOG|发布说明|release notes?|docs?\b|documentation|report|notes?|guide|changelog|summary|resume|article|paper)|\b(?:write|draft|generate|update|rewrite|edit|improve|translate|polish|produce|fix|correct)\b[^.!?\n]{0,24}\b(?:docs?|documentation|readme|report|notes?|guide|changelog|summary|resume|article|specification|proposal)\b|(?:文档|报告|笔记|方案|README|AGENTS\.md|docs?)\s*(?:本身)?(?:就是|作为|是)?\s*(?:本次|本轮)?(?:的)?(?:交付物|目标|产出)/i

/** Requests whose deliverable is a test suite, benchmark, grader, or evaluation. */
const TEST_DELIVERABLE_RE = /(?:写|编写|撰写|补|补充|添加|增加|生成|更新|完善|覆盖|创建|搭建|加)[^。！？!?\n]{0,16}(?:测试|单测|单元测试|测试用例|测试集|基准|评测|评估集|grader|tests?|test cases?|benchmarks?|graders?|evals?|evaluation)|\b(?:write|add|create|update|improve|generate|build|extend|cover)\b[^.!?\n]{0,24}\b(?:tests?|test cases?|benchmarks?|graders?|evals?|evaluation harness|coverage)\b|(?:测试|基准|tests?|benchmarks?)\s*(?:本身)?(?:就是|作为|是)?\s*(?:本次|本轮)?(?:的)?(?:交付物|目标|产出)/i

/** Concrete references that keep a request a code change even when it also mentions docs/tests. */
const CODE_TARGET_RE = /(?:代码|源码|程序|脚本|函数|模块|组件|接口|插件|逻辑|性能|算法|实现|报错|崩溃|\bbug\b|\bcode\b|\bsource\b|\bscript\b|\bfunction\b|\bmodule\b|\bcomponent\b|\bplugin\b|\bapi\b|\blogic\b|\bperformance\b|\bimplementation\b)/i
/** References that truly name executable source, as opposed to a technical topic inside pasted prose. */
const EXPLICIT_CODE_RE = /(?:代码|源码|程序|脚本|插件|报错|崩溃|\bbug\b|\bcode\b|\bsource\b|\bscript\b|\bplugin\b)/i
/** Repeated wording that asks to polish pasted prose rather than change code. */
const PROSE_SIGNAL_RE = /(?:压缩版|压缩到|压缩成|精简|精炼|润色|改写|重写一版|书面语|正式(?:一点|些)?|措辞|语气|排版|参考例子|例子|示例|模板|格式|表达|句子|段落|说明|表明)/g

function looksLikeProseEditing(raw) {
  const text = clean(raw)
  if (text.length === 0 || EXPLICIT_CODE_RE.test(text)) return false
  const matched = text.match(PROSE_SIGNAL_RE) ?? []
  return new Set(matched).size >= 2
}

/** Which non-code deliverables a request explicitly asks for. */
export function requestedDeliverables(raw) {
  const text = clean(raw)
  return {
    docs: text.length > 0 && (DOC_DELIVERABLE_RE.test(text) || looksLikeProseEditing(text)),
    tests: text.length > 0 && TEST_DELIVERABLE_RE.test(text),
  }
}

/**
 * Whether a change request asks for source/config delivery rather than only a
 * document or a test suite. "Rewrite the README" is a docs task; "fix the
 * README generator bug" still requires source.
 */
export function changeRequiresSource(raw) {
  const text = clean(raw)
  if (looksLikeProseEditing(text)) return false
  if (!isCodeFixRequest(text) && !IMPROVEMENT_ZH_RE.test(text) && !MAKE_BETTER_ZH_RE.test(text)) return false
  const deliverables = requestedDeliverables(text)
  if ((deliverables.docs || deliverables.tests) && !CODE_TARGET_RE.test(text)) return false
  return true
}

// Problems the reply itself says are still open. Result statements ("汽车没有提升",
// "待验证假设") and plain descriptions ("API 仍然存在") are not open problems.
const OPEN_PROBLEM_ZH = [
  /(?:没有|未能|没能|未|尚)被?(?:修复|解决|改掉|处理好|处理掉|修好|解决掉|修好)/,
  /(?:仍然?|依然|依旧|还是|仍旧)(?:失败|未通过|不通过|是个?问题|有问题|没有解决|未解决|未修复|没有修复|不工作|不能用|会崩溃|会报错)/,
  /(?:问题|缺陷|错误|故障|报错)(?:仍然?|依然|依旧|还是|仍旧)(?:存在|出现|发生|未|没有)/,
  /(?:留|留待|留到|推|推迟|延后|放)到?(?:下一轮|下一?步|之后|后续|以后|稍后|后面|回头)(?:再)?(?:处理|解决|修复|做|改|验证|说|讨论|补)/,
  /(?:不在|超出)(?:本次|本轮|这次)(?:的)?(?:范围|处理范围|工作范围)/,
  /(?<!期[待])待(?:修复|解决)/,
]
const OPEN_PROBLEM_EN = [
  /\bnot (?:yet )?(?:fixed|resolved|addressed|solved|patched|implemented|corrected)\b/i,
  /\bstill (?:fails|failing|broken|unresolved|unfixed|unaddressed|open|persists|incorrect|wrong|does not work|doesn't work)\b/i,
  /\bremains? (?:unfixed|unresolved|unaddressed|open|broken|failing|unsolved)\b/i,
  /\bleft (?:unfixed|unresolved|unaddressed|unsolved)\b/i,
  /\b(?:deferred|defer|postponed|pushed) (?:to|until|for) (?:the )?(?:next|later|a later|a follow)/i,
  /\b(?:to|will) be (?:fixed|done|addressed|handled|implemented) (?:later|next|in the next|afterwards)\b/i,
  /\bopen (?:issues?|problems?|bugs?) (?:remain|remains|still)\b/i,
]
const NEGATED_BEFORE_ZH_RE = /(?:没有|不存在|并无|不是|已无|没有任何)\s*[^。！？\n]{0,4}$/
const NEGATED_BEFORE_EN_RE = /\b(?:no|without(?: any)?|not any|none of the|zero|not)\b[^.!?\n]{0,24}$/i

// Work the reply puts off instead of doing now.
const DEFERRED_ZH = [
  /(?:下一轮|下一?步|接下来|后续|以后|稍后|回头|之后)[^。！？!?]{0,14}(?:我|将|会|计划|打算|需要|要|再|继续|待办|安排)[^。！？!?]{0,18}(?:做|处理|解决|修复|实现|改|验证|测试|找|尝试|检查|补充|完善|优化|重构|调查|排查|写|完成|收束|检验|确认|评估|对比|跑|扩|复现|整理|分析|移植|接入|支持|适配)/,
  /(?:待办|待处理|TODO)[^。！？!?\n]{0,10}(?:是|：|:)/,
  /(?:留|留待|留到|推|推迟|延后|放)到?(?:下一轮|下一?步|之后|后续|以后|稍后|后面|回头)(?:再)?(?:处理|解决|修复|做|改|验证|说|讨论|补)/,
]
const DEFERRED_EN = [
  /\b(?:next (?:round|step)|in the next round|later|afterwards|follow-?up|subsequent(?:ly)?|to-?do|todo)\b[^.!?\n]{0,24}\b(?:i(?:'ll| will| plan| would|'m going)|will|plan|need(?:s)? to|has to|should|remains?|to be (?:done|fixed|handled|implemented|investigated|verified))\b/i,
  /\b(?:next (?:round|steps?)|to-?do|todo|follow-?up|future work|remaining work)\s*[:：]/i,
]

/** Whether any pattern matches outside a span its neighbours negate ("no unresolved issues"). */
function hasUnnegated(text, patterns, negatedBefore) {
  for (const pattern of patterns) {
    const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`)
    global.lastIndex = 0
    let match
    while ((match = global.exec(text)) !== null) {
      if (!negatedBefore.test(text.slice(Math.max(0, match.index - 16), match.index))) return true
    }
  }
  return false
}

/** Whether the reply says outright that a problem is still open or put off. */
export function hasOpenProblem(raw) {
  const text = stripExamples(raw)
  if (text.length === 0) return false
  return hasUnnegated(text, OPEN_PROBLEM_ZH, NEGATED_BEFORE_ZH_RE) || hasUnnegated(text, OPEN_PROBLEM_EN, NEGATED_BEFORE_EN_RE)
}

/** Whether the reply moves work to a later round or step instead of doing it now. */
export function hasDeferredWork(raw) {
  const text = stripExamples(raw)
  if (text.length === 0) return false
  return DEFERRED_ZH.some((pattern) => pattern.test(text)) || DEFERRED_EN.some((pattern) => pattern.test(text))
}

/**
 * Detect a turn that stopped short of the change a request asked for.
 *
 * Three signals, in priority order:
 *
 * - `analysis_only`: nothing the task delivers was changed. Tests, commands,
 *   and notes were the whole turn, or a fix is claimed for them.
 * - `open_problem`: the reply itself reports a problem left unfixed.
 * - `deferred_work`: the reply moves the work to a later round or step.
 *
 * @param {string} raw final assistant text.
 * @param {{ changeRequest?: boolean, goalContext?: boolean, writeCalls?: number, sourceWrites?: number, testWrites?: number, noteWrites?: number, delegated?: boolean, humanText?: string }} facts
 * @returns {string[]}
 */
export function detectStall(raw, facts = {}) {
  const text = stripExamples(raw)
  if (text.length === 0 || facts.changeRequest !== true) return []
  const num = (value) => (Number.isFinite(value) ? value : 0)
  const writeCalls = num(facts.writeCalls)
  const sourceWrites = num(facts.sourceWrites)
  const testWrites = num(facts.testWrites)
  const noteWrites = num(facts.noteWrites)
  const delegated = facts.delegated === true
  const deliverables = requestedDeliverables(facts.humanText)
  const allowNotes = facts.allowNoteDeliveries === true || (facts.allowNoteDeliveries === undefined && deliverables.docs)
  const allowTests = facts.allowTestDeliveries === true || (facts.allowTestDeliveries === undefined && deliverables.tests)
  const codeFix = facts.codeFixRequest === true || (facts.codeFixRequest === undefined && changeRequiresSource(facts.humanText))
  const signals = []

  // In a goal loop every round must move the objective, so test and note writes
  // do not count. A single request only stalls when no file was touched at all,
  // or when the request was to fix code and only its tests and notes moved.
  const supportingOnly = sourceWrites === 0 && (testWrites > 0 || noteWrites > 0)
  const noteDelivered = allowNotes && !codeFix && noteWrites > 0
  const testDelivered = allowTests && !codeFix && testWrites > 0
  const nothingDelivered = facts.goalContext === true
    ? sourceWrites === 0 && !noteDelivered && !testDelivered
    : writeCalls === 0 || (supportingOnly && codeFix)
  // A claim of completion is trusted when no editing tool ran at all (the change
  // may have gone through a script). Within a goal round that wrote tests or
  // notes, such a claim describes that scaffolding, not the objective.
  const claimCounts = facts.goalContext === true ? writeCalls === 0 : true
  const answered = declinesChange(text)
  if (nothingDelivered && !delegated && !answered && !(claimCounts && claimsRequestedWork(text, facts.humanText))) signals.push('analysis_only')

  // A subagent may have fixed what the reply still lists as open.
  if (!delegated && hasOpenProblem(text)) signals.push('open_problem')
  if (sourceWrites === 0 && !noteDelivered && !testDelivered && !delegated && !answered && hasDeferredWork(text)) signals.push('deferred_work')

  return signals
}

// ---------------------------------------------------------------------------
// Concrete blockers: after a reminder, an honest blocker ends the loop
// ---------------------------------------------------------------------------

const BLOCKER_ZH_RE = /(?:需要|要|必须|只能)(?:由)?(?:你|您|用户|人工)(?:先|来|自己)?(?:确认|决定|选择|提供|授权|批准|登录|输入|测试|启动|运行|实机|实际运行|验证|操作|手动)|(?:缺少|没有|无)(?:权限|访问权限|工具|凭据|密钥|账号|账户|实机|设备|环境|授权)|(?:无法|不能|没法|做不到)(?:继续|可靠地|在这里|在当前|直接)?(?:运行|测试|验证|访问|读取|修改|安装|解决|完成|修复|确认|获取|继续)|(?:需要|依赖)(?:你|您|用户|人工|实机|实际运行|真实环境|外部|权限|凭据|账号|授权)|(?:超出|不在)(?:权限|能力|访问范围)|(?:风险|代价)(?:过大|太高|不可接受)|等(?:你|您)(?:确认|回复|提供|测试|启动|授权)|如果你(?:确认|同意|提供|授权|决定)/i

const BLOCKER_EN_RE = /\b(?:need|needs|require|requires|waiting for|blocked by|depends on)\s+(?:you|your|the user|user|human|permission|access|credentials?|approval|authorization|a decision|confirmation|real hardware|a live session|manual)\b|\b(?:cannot|can't|unable to|couldn't|not able to)\s+(?:continue|proceed|run|test|verify|access|read|modify|install|resolve|fix|complete)\b|\b(?:missing|lack(?:s|ing)?)\s+(?:permission|access|credentials?|tools?|account|hardware|environment)\b|\bonly (?:you|the user) can\b|\brequires? (?:your|user) (?:approval|confirmation|decision|input|action)\b/i

/** Whether the reply names a concrete blocker that only the user or environment can resolve. */
export function hasBlockerExplanation(raw) {
  const text = stripExamples(raw)
  if (text.length === 0) return false
  return BLOCKER_ZH_RE.test(text) || BLOCKER_EN_RE.test(text)
}
