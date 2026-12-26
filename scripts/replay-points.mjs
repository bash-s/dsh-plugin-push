// Dump every stopping point in decompressed session logs as JSON lines:
// the verdict, folded counters, instruction, reply, and tool calls. Real Push
// messages already in a log are boundaries too, so the counts match what the
// plugin actually steered. No model is called and no live state is modified.
// usage: node scripts/replay-points.mjs <pluginRoot> <out.jsonl> <session.jsonl>...
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const [pluginRoot, outFile, ...files] = process.argv.slice(2)
const load = (rel) => import(pathToFileURL(join(pluginRoot, rel)).href)
const { applyEvent, initTracker } = await load('lib/tracker.js')
const { decide } = await load('lib/decide.js')
const { toolEffect, writeTargets, parseToolArguments } = await load('lib/tools.js')
const { DEFAULTS } = await load('lib/config.js')
const { claimsRequestedWork, isChangeRequest, isCodeFixRequest, detectStall } = await load('lib/detectors.js')
const config = { enabled: true, ...DEFAULTS.nudges }
const rows = []
for (const file of files) {
  const id = file.split(/[\\/]/).pop().replace(/\.jsonl$/, '')
  const raw = readFileSync(file, 'utf8')
  if (raw.length < 80) continue
  let s = initTracker()
  let lastAssistantSeq = -1
  let evaluatedSeq = -2
  let lastText = ''
  let calls = []
  let humanAtCallStart = 0
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let e
    try { e = JSON.parse(line) } catch { continue }
    if (e.type === 'tool/call') {
      const effect = toolEffect(e.data?.name, e.data?.arguments)
      const args = parseToolArguments(e.data?.arguments)
      calls.push({ seq: e.seq, name: e.data?.name, effect, targets: writeTargets(e.data?.name, args), desc: typeof args.description === 'string' ? args.description.slice(0, 140) : '', cmd: typeof args.command === 'string' ? args.command.slice(0, 220) : '' })
    }
    if (e.type === 'assistant/message') {
      const content = e.data.message?.content ?? []
      lastText = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
      lastAssistantSeq = e.seq
    }
    const before = s
    s = applyEvent(s, e)
    if (e.type === 'user/message') {
      const k = e.data.source?.kind
      if (['user', 'goal', 'agent-message'].includes(k) || k === 'push') {
        // Counters reset at a new instruction; push resets progress but work is attributed to the same instruction.
        calls = calls.filter((c) => c.seq >= e.seq)
      }
    }
    if (evaluatedSeq === lastAssistantSeq) continue
    if (before.lastAssistantText.length === 0 || before.lastAssistantHasToolCalls === true) continue
    if (e.type !== 'turn/end' && e.type !== 'user/message') continue
    if (e.type === 'user/message' && ['time-context', 'runtime-context', 'agent-instructions', 'ptc-mode', 'skill-catalog'].includes(e.data.source?.kind)) continue
    evaluatedSeq = lastAssistantSeq
    const verdict = decide(before, e.data.turn ?? before.turn, config)
    rows.push({
      id, seq: e.seq, turn: before.turn, at: e.type, instructionKind: before.instructionKind, goal: before.turnIsGoal === true, goalRound: before.goalRound, nudges: before.nudgesThisTurn,
      humanText: before.humanText, reply: lastText,
      counters: { read: before.readCalls, run: before.runCalls, write: before.writeCalls, src: before.sourceWrites, test: before.testWrites, note: before.noteWrites, delegate: before.delegateCalls },
      verdict, changeRequest: isChangeRequest(before.humanText), codeFix: isCodeFixRequest(before.humanText), goalChange: isChangeRequest(before.goalObjective), claims: claimsRequestedWork(lastText, before.humanText), claimsGoal: before.goalObjective ? claimsRequestedWork(lastText, before.goalObjective) : false,
      stall: detectStall(lastText, { changeRequest: isChangeRequest(before.goalObjective || before.humanText), goalContext: before.turnIsGoal === true, writeCalls: before.writeCalls, sourceWrites: before.sourceWrites, testWrites: before.testWrites, noteWrites: before.noteWrites, delegated: before.delegateCalls > 0, humanText: before.humanText }),
      calls,
    })
  }
}
writeFileSync(outFile, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
console.log(`wrote ${rows.length} stopping points to ${outFile}`)
