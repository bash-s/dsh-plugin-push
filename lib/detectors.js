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

const PLAN_HEADING_RE = /(?:(?:修改|修复|改动|实施|操作|解决|处理|部署|安装|迁移|升级)(?:方案|步骤|计划|清单|流程))|(?:(?:执行计划|行动计划|实施方案|改动清单|操作清单|下一步计划|接下来要做的))/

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
 * @param {{ actionCalls?: number }} [options] action-class tool calls this turn.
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
  const actionCalls = Number.isFinite(options.actionCalls) ? options.actionCalls : 0
  // Real work plus an unqualified completion claim makes a following offer an
  // optional extra, not a deferral. Offers that continue/remaining work still
  // count because PARTIAL_MARKER_RE disqualifies the completion claim.
  const fullCompletion = actionCalls > 0 && COMPLETION_CLAIM_RE.test(text) && !PARTIAL_MARKER_RE.test(text)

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

  if (actionCalls === 0 && looksLikePlanOnly(text)) add('plan_only')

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

const HEDGE_ZH_RE = /(应该是?(?:可以|能|没问题|没问题了|行了|好了|会好)|应该没啥问题|按理说|估计(?:没问题|可以|能)|大概(?:没问题|可以|能)|可能(?:会|有|还|存在)(?:问题|风险|错误|失败|遗漏|需要)|似乎|好像(?:可以|没问题|能)|尚未(?:验证|测试|运行|确认|检查)|没有(?:实际)?(?:运行|去)?(?:测试|验证|确认|检查)|未(?:运行|测试|验证|确认|检查)|没法(?:运行|测试|验证|确认|检查)|无法(?:运行|测试|验证|确认|检查)|没能(?:运行|测试|验证|确认|检查)|(?:未|没)(?:做|进行)(?:过)?(?:测试|验证)|没法确认|无法确认|不确定(?:是否|能不能|是不是)?|还没验证|还没测试)/

const HEDGE_EN_RE = /\b(should (?:work|be fine|be ok|be okay|be good)|probably (?:works?|fine|ok|okay)|untested|not (?:been )?tested|not verified|unverified|haven'?t (?:run|tested|verified|checked|been able to (?:run|test|verify))|didn'?t (?:run|test|verify|check)|couldn'?t (?:run|test|verify|check)|not yet (?:verified|tested|run|checked)|might (?:work|have|need|cause|not)|may (?:have|need|cause|not)|presumably|i assume|assuming (?:it|this) works?|should be (?:fine|ok|okay|good|correct))\b/i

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
