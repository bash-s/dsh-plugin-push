# dsh-plugin-push

**Your flash agent stops at telling you what to change. Push makes it stay and finish the job.**

[![version](https://img.shields.io/badge/version-1.4.0-blue)](package.json)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.3.x-8A2BE2)](https://github.com/deepseek-ai/deepseek-harness)
[![tests](https://img.shields.io/badge/tests-170%20passing-brightgreen)](test/)
[![dependencies](https://img.shields.io/badge/dependencies-0-success)](package.json)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that turns *"you can fix this by…"* into *"I fixed it, verified it, and here is how to roll it back."*

It targets two concrete failure modes. In the first, a fast model does the reading, writes a confident plan or asks *"Would you like me to go ahead?"*, then ends the turn. The second is quieter: round after round of running tests, comparing experiments, and updating progress notes — the findings and the "next steps" go into a report, and the thing that was supposed to improve is left untouched. Either way the human is left to do the work, decode the jargon, guess whether anything was tested, and remember the lesson for next time. Push puts the working standard back in front of the model — and, at the exact moment a turn would close on talk or on tests alone, gives it one more step to actually act.

English | [中文](README.zh.md)

---

## The problem

> "I'd suggest updating the timeout in `config.yml`."
> "You can run `npm test` yourself to verify."
> "If you'd like, I can make those changes for you."

These replies are polite, often technically correct, and nearly useless to the person who asked for the problem to be solved.

The other ending looks much busier, and is harder to spot:

> "Round 3 complete: I turned last round's after-the-fact probe into the official grader v2 and ran a fresh replication; for the first time there is a clear directional difference…"
>
> (From a real `/goal` session: eight rounds in a row added tests, ran comparisons, and updated the progress note. The harness that was supposed to improve did not change until the person stepped in.)

Four things go wrong at once:

1. **Explaining is cheaper than doing.** Writing a plan feels like progress, so the model stops there and saves itself the risky part: editing, running, checking the result.
2. **Testing and analysis look like work.** Building a benchmark, running an experiment, and writing a retrospective all produce real tool calls and output, so the model easily treats them as delivery — and a check that merely counts "tools were run" cannot tell the difference either. The system that was supposed to change stays as it was.
3. **The human cannot easily judge the hand-off.** Someone with little technical background cannot tell whether the suggestion is safe, complete, or the best option — and asking "shall I?" returns the decision to the person least able to make it.
4. **The lesson evaporates.** A pitfall hit today is forgotten tomorrow, because it lived only in one transcript instead of the project's notes.

"Be proactive" in a system prompt is a good start, but it is still only a suggestion, easiest to forget at the end of a long turn. The place that matters is the **stopping point itself**.

## The idea: push at the stopping point

DeepSeek Harness has a checkpoint designed for exactly this. `agent/turn-stopping` fires after the model's reply has settled and before the turn closes. A listener can call `agent.steer()` to put a message back into the same turn; the model then has to answer it before the turn can end.

Push uses that checkpoint in two layers:

1. **A doctrine that is always there.** For matching models, a system-prompt section states what good work means: act, recommend and proceed, back up, verify, explain plainly, improve on the request, record the lesson.
2. **A reminder, only when the first pass stopped short.** Push reads the turn's durable session log, sorting the turn's tool calls into reads, runs, writes, and delegations, and sorting writes by path into source, tests, and notes. Only when the reply offered a plan, asked permission, handed steps back to the user, promised to act without doing it, **only tested, investigated, or analysed without changing the source**, reported an unsolved problem, moved work to a later round, or — after real edits — was terse, hedged, or admitted it was unfinished, does Push steer one short, specific reminder into the same turn. Every `/goal` round is checked the same way, with the round's objective as the instruction. The model gets another step to act, verify, and explain.

A typical exchange, abridged:

```text
You: 帮我修复登录页的 bug，并跑一下测试。

Agent (after reading auth.ts — investigation only):
  原因找到了：auth.ts 里的过期判断写成了 >。
  如果你需要，我可以帮你修复并运行测试。

Push (before the turn closes — collapsed context notice):
  [Push 提醒 1/2] 你刚才停在了说明而不是交付上……
  本轮你只做了只读调查，还没有实际改动或执行。
  检测到的信号：停在征求同意或"我可以帮你"上，而不是直接动手。
  ……现在重新判断并直接推进……

Agent (next step, same turn — edited auth.ts, ran npm test):
  已修复 auth.ts 的过期判断并运行测试：12 项全部通过。
  改动是把 > 改成 >=，因为旧判断会漏掉恰好过期的 token。
  回退可执行 git checkout -- auth.ts。
```

The reminder is recorded as non-human context (`source.kind = "push"`, `form = "notice"`), so DSH Chat shows it as a collapsed row inside the turn's process — not as a message the user typed.

A round that only measured, inside a `/goal` loop (abridged):

```text
Agent (goal round 3 — wrote 3 test files and 1 progress note, did not touch the harness):
  Round 3 complete: I turned last round's after-the-fact probe into the official grader v2…

Push (before the turn closes — collapsed context notice):
  [Push check 1/2] This turn stopped at testing, investigating, and analysing; nothing real has been changed yet.
  This turn: 5 read/search calls; 12 command or test runs; 4 file edits (3 test/benchmark, 1 doc/note) — only testing, investigating, or note-taking; no source code, configuration, or deliverable file was changed.
  Current objective (round 3/10): make Harness² actually raise the model's benchmark scores
  Including this one, 3 rounds in a row have delivered no code change (only tests, commands, or notes).
  Detected signal: testing, investigating, or analysing without delivering a code change.
  Testing and analysis are intermediate steps, not delivery. Act now:
  - Turn what you found into an actual fix: change the project code, configuration, or rules themselves, instead of adding tests, benchmarks, or progress notes.
  ……

Agent (next step, same turn — changed the base harness rules and re-ran the benchmark):
  I turned the problem the tests exposed into a fix and wrote it into the project's default base harness…
```

## What the agent is asked to do

The doctrine is deliberately short enough to stay in context, and concrete enough to check oneself against.

| Principle | What it means in practice |
|---|---|
| **Act first** | Once the goal is understood and the facts are checked, use the available tools and permissions to finish every safe step and verify it. "I suggest…", "You can…", "Shall I…?" is not delivery. Pure Q&A, explicit advice/review requests, plan mode, and read-only limits are respected. |
| **Testing, investigating, and analysing are not delivery** | When the task is to fix, improve, or implement something, running tests, gathering information, and analysing are intermediate steps. When you find a problem, go on to fix it and verify the fix; do not end with a report of the problems found, the experiments that failed, or a "next steps" plan, and do not push work you could do now into the next round. To improve a system, change its own code, configuration, or rules instead of only adding tests and records; updating a progress or status note does not complete an engineering task. |
| **For a vague request, do what you recommend** | Investigate first, choose the safest effective approach, carry it out, and state your assumption and reason in a sentence or two. Ask only when a choice is irreversible, costly, or must be made by the user; then give two or three options with consequences and put your recommendation first. |
| **Back up before changing** | Make the change reversible first: prefer a Git branch, commit, or transaction; otherwise copy each file you will change to a timestamped backup (for example under `.push-backups/`) and keep the original. For risky operations, databases, and system configuration, confirm the recovery path first. Never claim a backup, test, or rollback that you did not actually perform. |
| **Verify before saying done** | Run the relevant checks or tests and read the output; fix failures. If you cannot verify something, say why and what the impact is. Do not paper over it with "should be fine". |
| **Make it easy to understand** | Reply in the user's language. Lead with the result and what it means for them, then why you chose this approach and the trade-offs; explain jargon. When options exist, put the recommended one first with its cost and benefit. If you chose for the user, say what you chose, why, and how to switch back. |
| **Improve on the user's idea** | Treat the user's goal as the baseline: proactively find and remove hidden risks and edge cases, or propose a better approach and explain why, without changing what they actually want. Ideas beyond your authority belong in the options list. |
| **Ask yourself before stopping** | Is it really done? What is the evidence? Were the problems you found fixed, or only measured? When you find a gap or a reusable lesson, record it briefly and concretely in the project's `AGENTS.md` (or a note under `docs/` when that fits better), not only in the conversation. Keep going while something useful remains. |

Chinese is the default doctrine language; set `prompt.language: "en"` for English, and add house rules with `prompt.extra`.

## Features

| | |
|---|---|
| 🎯 **Scoped to flash models** | Applies to model ids matching `*flash*` by default (`deepseek-flash`, `deepseek-v4.1-flash-1214`, …). Globs are configurable and case-insensitive; `[]` covers every model. |
| 📜 **Always-on doctrine** | System-prompt section `push:doctrine` (order 720) carries the eight working principles above. Chinese or English, with optional `prompt.extra`. |
| 🧭 **Action reminders** | `offers_to_act`, `hands_work_to_user`, `promise_without_action`, and `plan_only` trigger an `act` reminder that asks for real tool calls, a rollback path, verified results, and — if truly blocked — the concrete blocker with recommended options. |
| 🧪 **Testing is not delivery** | `analysis_only`, `open_problem`, and `deferred_work` fire an `act` reminder when the instruction asks to fix, improve, or implement something and the turn only ran tests, investigated, or wrote tests and notes without touching the source — or when the reply admits a problem is unsolved or moves work to a later round. Tool calls are classed as reads, runs, writes, and delegations, and writes are sorted by path into source, tests, and notes, so a shell command that runs tests no longer counts as "acted". |
| 🔄 **Covers `/goal` rounds** | In a goal round the round's objective is the instruction, checked by the same rules; the reminder names the objective, the round number, and how many rounds in a row delivered no change. The goal wrap-up and monitoring or summary objectives do not trigger. |
| 🔍 **Final-check reminders** | After real work, `unfinished`, `hedge`, and `terse` trigger a `review` checklist: completion evidence, verification, backups and rollback, a readable explanation, and any lesson worth recording. |
| 🗣️ **Reasons, not scolding** | The specific signal labels are written into the model-facing reminder, the collapsed notice summary, and `/push status` — for example "把步骤交回用户" or "答复过短". |
| 🛡️ **Quiet when it should be** | Skips small talk, pure knowledge/advice questions, explicit read-only requests, plan mode, output-token truncation, quoted examples and code snippets, negated unfinished mentions, and completed work followed only by an optional extra or aftercare hint. |
| 🎛️ **Per-session controls** | `/push status`, `/push quiet`, `/push off`, `/push on`. Status reports actual registration/attachment, model match, and reminders fired with the latest kind, stage, and signals. |
| 🧩 **Zero runtime dependencies** | Plain ESM plus Node built-ins. Adds no model tools, changes no permissions or approval policy, and needs no build step. |
| 🌐 **Localized everywhere** | English and Chinese titles, descriptions, detail pages, icon and text-free preview; reminders follow the user's message language by default. |

## Install

### Requirements

- **DeepSeek Harness 0.3.x** — built and verified against `0.3.0-rc.5`; the manifest declares `engines.dsh: "^0.3.0-rc.5"`, so older releases refuse this plugin version.
- **No plugin runtime dependencies** — only public Host extension points and Node built-ins are used. There is no build step.
- A configured model route whose model id matches `models` (default `*flash*`). The default matches ids such as `deepseek-flash` and `deepseek-v4.1-flash-1214`.

### Compatibility

| Plugin | DSH | Runtime dependencies | Test suite |
|---|---|---|---|
| **1.3.x** (this checkout) | `^0.3.0-rc.5` | none | 170 passing (`node --test`) |

### From Plugin Manager

1. Open **Plugins** → **Add plugin** → **Local directory**, and pick this folder.
2. Enable **Push action nudger** (Chinese UI: **Push 行动鞭策**).

### From a Git repository

```text
plugin_manager action=install_bundle target=github:<owner>/<repo>
```

Keep `package.json` at the repository root — DSH reads `dsh.bundle.patch` from there. The bundle inserts one row: id `push`, package `dsh-plugin-push`.

### After installing

Plugin Manager links a local directory, so new sessions pick up the files on disk. After changing the plugin files, recompose it to reload: toggle the plugin off and on in **Plugins**, or ask DSH's plugin manager to enable the `include:push` row again.

### Verify it works

- **Plugins** lists **Push action nudger** with its icon and localized detail page.
- A new flash session's system prompt includes the Push heading — `## Push：把事做成，再做漂亮` or `## Push: finish the job, then finish it well`.
- `/push status` reports the current model as matching, `已注册生效` / `registered and active` for the doctrine, attached reminders, and `0` reminders fired so far; inside a goal round it also shows the objective and the round.
- Give the agent an actionable task that it only *investigates* and then answers with a plan or "shall I?". Before the turn closes, a collapsed notice should appear with `[Push 提醒 1/2]` (English: `[Push check 1/2]`), and the same turn should continue with the agent acting on it.
- Set a code-changing objective with `/goal`. When a round ends after producing only tests, experiments, and progress notes, `[Push 提醒 1/2] 这一轮停在了测试、调查和分析上……` should appear, naming the "current objective (round N/M)".

## Usage

### `/push` commands

| Command | Effect |
|---|---|
| `/push` or `/push status` | Shows whether this session is active, quiet, or paused; whether the model matches; whether the doctrine really registered and the reminder listener really attached; and how many reminders fired this session in this process, with the latest kind, stage, and signals. Inside a goal round it also shows the current objective, the round number, and how many earlier rounds in a row delivered no change. |
| `/push quiet` | **Doctrine only** for this session: reminders are paused. Useful when extra steps cost more tokens than you want, or when a gentle steer is enough. |
| `/push off` | Pauses **everything** for this session: the doctrine section renders empty and reminders are skipped. Useful for plain conversation or read-only consulting. |
| `/push on` | Restores the doctrine and reminders for this session. |

Session modes live in process memory. A plugin reload, DSH restart, or new session returns to the configured default. To turn the plugin off globally, disable it in **Plugins** or set `enabled: false`.

### The normal loop

```mermaid
flowchart LR
  A["Human instruction"] --> B["Agent reads, investigates, acts"]
  B --> C["turn-stopping<br/>before the turn closes"]
  C -->|"verified result, no deferral or risk"| D["Turn closes"]
  C -->|"plan / offer / hand-off / promise / tested but unchanged / deferred"| E["act reminder steered"]
  C -->|"after work: unfinished / hedged / terse"| F["review reminder steered"]
  E --> G["Same turn, next step<br/>act, verify, explain"]
  F --> G
  G --> C
  C -.->|"maxPerTurn reached"| D
```

### What triggers a reminder

Push inspects only the open turn's durable events: the latest human instruction (the round's objective inside a goal round), the turn's tool calls sorted by class and write target, the final assistant reply, plan-mode state, earlier reminders, and the stream's finish reason.

| Signal | Verdict | What the reminder asks |
|---|---|---|
| `offers_to_act` — only offering or asking permission ("If you'd like, I can…", "Should I…?") | `act` | Stop offering. If the user wants a result and the next step is within your tools and authority, do it now; make it reversible first, then verify and report. |
| `hands_work_to_user` — "You can edit…", "Please run…", "Next, you…" | `act` | The user asked for the outcome, not homework. Do the step yourself or name the concrete blocker. |
| `promise_without_action` — "I'll do that now", "Let me fix it" without a tool call | `act` | Stop promising. Call the tool in this step and report verified results. |
| `plan_only` — a plan or numbered procedure, no file changed this turn, and no claim in the reply that the change is already made | `act` | Execute the plan you already wrote; if the user only wanted advice or review, deliver that final answer with its evidence. |
| `analysis_only` — the instruction asks to fix, improve, or implement something, but the turn changed no source, configuration, or deliverable file (it ran tests, investigated, or only wrote tests and notes) | `act` | Testing and analysis are intermediate steps. Turn what you found into an actual fix: change the project code, configuration, or rules themselves instead of adding tests, benchmarks, or progress notes; pick the most important issue you can act on now, change it, and verify. |
| `open_problem` — the reply says outright that a problem is not fixed or resolved ("still crashes", "not in effect yet") | `act` | Of the problems you listed, fix and verify the most important one you can act on now; for the rest, say one by one why they cannot be fixed now. |
| `deferred_work` — the reply moves work it could do to a later round or step ("next round I'll…") | `act` | Do now what you said you would do "next round": complete at least one verifiable change. |
| `unfinished` — TODO, "only part is done", "not yet implemented", remaining work | `review` | Finish what can be finished, or state plainly what is blocked and why. |
| `hedge` — "should be fine", "might still have issues", "not tested", uncertain conclusions | `review` | Run the relevant check or test and read the result; if verification is impossible, explain why and the impact. |
| `terse` — fewer than 32 visible characters in the final reply | `review` | Explain in plain language what changed, why, what it means for the user, how to roll back, and whether anything remains. |

The reminder text also says what was observed — for example "本轮你只做了只读调查，还没有实际改动或执行", "本轮读取/检索 5 次；运行命令或测试 12 次；修改文件 4 次（测试或基准 3、文档或笔记 1）", or "本轮你做过一些操作，但收尾仍把后续留给了用户或在征求同意" — followed by the specific trigger labels.

The last three signals apply only when **the instruction itself asks for a change** (fix, solve, implement, deploy, …) or the turn is a goal round, and they depend on the tool classes: `write`, `edit`, and `apply_patch` count as source, test, or note writes according to their paths; `pwsh` and `bash` always count as "runs", and the plugin does not guess which files a command edited from its text. In top-level sessions that expose DSH's `workspaceChanges` service, Push also merges the file summary behind the turn's `workspace/changes` event (on the first real `turn/start` it moves its stopping listener after workspace-changes so that the summary already exists). A git working-tree snapshot sees source or configuration edited by a shell command and classifies it by the same paths; later summaries for the same turn count only files that are new or changed relative to the latest instruction/reminder baseline. Non-git workspaces, subagent sessions, and older hosts without the service fall back to tool calls and a completion claim in the reply ("replaced X with Y and re-ran the suite"); a future-tense "I will…" does not count. When the request explicitly asks for documentation or tests ("turn this into a report", "add unit tests and benchmarks for the core module"), writes of that kind count as delivery; a code goal that only writes a report or tests still triggers.

Open-ended improvement requests count as change requests too: ordinary instructions such as "raise accuracy", "improve the scoring script's quality", "reduce memory usage", "make this framework more reliable", or "make X really improve the score" name a concrete object and require a source change; building only an evaluation, running a baseline, and writing a report still triggers `analysis_only`. A `/goal` round treats its concrete objective as a change request by default, unless it explicitly asks only for research, evaluation, comparison, summarising, monitoring, explanation, or read-only inspection, or is a stop, retraction, or pure question.

Coexistence with other supervision/continuation plugins: Work Supervisor reminders arrive as fresh turns with `source.kind = "schedule"`, Progress Nudge reminders/continuations use `progress-nudge`, continue-on-limit continuations use `dsh-continue-on-limit-host`, and dsh-supervisor worker relays use `coordinator`; Push does not mistake them for human instructions or its own reminders. Push's action reminders borrow Work Supervisor's state-aware approach by carrying unfinished todos from the Host `todos` projection; stall reminders borrow Progress Nudge's quoting approach by including an excerpt of the model's closing words, with the second reminder quoting both the pre-reminder reply and the repeated wording so the model cannot merely rephrase itself. If another plugin has already queued a continuation during the same `agent/turn-stopping` dispatch (`inbox.nextStep` / `inbox.nextTurn` non-empty), Push yields instead of stacking a second steer; `max-tokens` remains owned by continue-on-limit and Push never intervenes. In subagent sessions, a `coordinator` relay from dsh-supervisor is accepted as the new delegated instruction.

### What a reminder looks like

A review reminder when an edit was followed by "改好了，应该没问题。":

```text
[Push 终检] 在交付前再核对一遍，并直接修正发现的问题：
检测到的信号：结论含糊或没有经过实际验证；答复过短，用户看不出做了什么、为什么和是否验证过。
- 任务真的完成了吗？实际运行相关检查或测试并读结果；没验证就如实说明……
- 有未完成的部分、TODO，或猜出来却没确认的风险吗？能修就修，能验证就验证备份和回退路径。
- 用户能看懂吗？用通俗的话说明改了什么、为什么这样做、对他有什么影响、如何回退……
- 有返工、踩坑或被纠正吗？把可复用的教训简短、具体地写进项目的 AGENTS.md……
若已完成并验证，直接给出最终答复，不必再调工具；还有能做的就继续。
```

Its collapsed notice summary reads something like `Push 终检：答复过短、结论含糊/未验证`. The English reminder (`[Push final check]`, `Detected signals: …`) is equivalent.

### When Push stays silent

- **Not a matching model** — or a delegated subagent when `includeSubagents: false` (then neither doctrine nor reminders apply).
- **Conversation, not a task** — greetings, thanks, acknowledgements, or pure knowledge/advice questions ("What is…", "How do I…", "Explain…"). Pure Q&A is never pushed toward edits.
- **The user asked for advice or inspection only** — "just check, don't change", "only give me a plan", "read-only", "don't modify".
- **Plan mode is active** — Push does not tell the model to edit while it is planning.
- **The goal is wrapping up** — the round in which `/goal` sends its closing instruction (no more tools, just a summary).
- **The instruction is a stop or a hold** — "Don't generate the report yet", "Stop the install." It asks for less, not more.
- **The reply argues against the change** — asked "should I install X?", the reply says "No need to install it, because…". That is an answer.
- **The instruction or objective is only monitoring, summarising, or explaining** — "wait for the training run to finish and summarise the AP", "explain what you changed". Checking and reporting are the deliverable of such tasks.
- **The user turned it down for this session** — `/push quiet` or `/push off`.
- **Real work is complete, followed only by an optional extra or aftercare** — "I've fixed it and all 12 tests pass. If you'd like, I can also run a regression suite." / "All done — you can open the page to view it." Offers to *continue remaining requested work* still count.
- **The reply only quotes examples or code** — paired quoted spans, fenced code blocks, and inline code are blanked before judgement. Negated mentions such as "there are no remaining tasks" or "没有未完成的 TODO" are not treated as admissions.
- **The turn ended in tool calls with no final text**, was cancelled, hit the output-token ceiling (the recorded `max-tokens` finish reason is read), or the session log could not be read. Diagnostics are logged; the turn is never broken.

### Budget and loop control

`maxPerTurn` bounds how many reminders the plugin inserts for one human instruction (one round, inside `/goal`) — default **2**. Once reached, the plugin stops for that instruction segment; a new human message (including mid-turn steering) starts a new segment.

It does **not** bound what one reminder costs. Each reminder gives the agent another step, and that step can run a chain of tool calls and several model requests. There is no token cap inside the extra step. After a reminder, a `review` is repeated only when the agent actually did new work. After an `act` reminder, a model that merely rewords the same "next round / still unresolved" answer without naming a concrete blocker gets the second and final reminder; if it states a concrete blocker — a decision only the user can make, missing permission or tools, a game that has to be run by hand — the loop ends there.

Matching subagents are included by default, which multiplies opportunities for extra steps. For token-sensitive use, prefer `/push quiet` in the current session, lower `maxPerTurn`, or set `includeSubagents: false`.

## Configuration

Every field is optional and defaulted. Override the `push` row in your profile's `cordis.patch.yml`:

```yaml
# ~/.dsh/profiles/<profile>/cordis.patch.yml
- id: push
  name: dsh-plugin-push
  config:
    enabled: true
    models: ['*flash*']        # case-insensitive globs; [] = every model
    includeSubagents: true     # also apply to matching delegated subagents
    prompt:
      enabled: true
      language: zh             # zh | en
      extra: ''                # house rules appended after the doctrine
    nudges:
      enabled: true
      maxPerTurn: 2            # 0–5 reminders per human instruction (or per goal round)
      act: true                # offers / hand-offs / promises / plan only
      stall: true              # tested but unchanged / open problems / deferred work
      goalRounds: true         # check every /goal round by the same rules
      workspaceChanges: true   # trust DSH workspaceChanges summaries for shell edits in git
      reviewAfterAction: true  # unfinished / hedged / terse after real work
      locale: auto             # auto | zh | en
    command:
      enabled: true            # /push status, quiet, off, on
```

On Windows the default profile path is `C:\Users\<your user name>\.dsh\profiles\desktop\cordis.patch.yml`. An override replaces the whole `config` object; omitted fields fall back to the defaults above, so write only what changes.

| Key | Default | Description |
|---|---|---|
| `enabled` | `true` | Master switch. `false` keeps the bundle installed but registers nothing. |
| `models` | `['*flash*']` | Model-id globs (`*` any run, `?` one character), case-insensitive. A pattern containing `/` also matches `provider/model`. `[]` matches every model. |
| `includeSubagents` | `true` | Also apply doctrine and reminders to matching delegated subagent sessions. Their task arrives from the parent agent as an `agent-message` and is used as the instruction. |
| `prompt.enabled` | `true` | Register the `push:doctrine` system-prompt section. |
| `prompt.language` | `zh` | Doctrine and `/push` reply language: `zh` or `en`. |
| `prompt.extra` | `''` | Extra house rules appended after the built-in doctrine. |
| `nudges.enabled` | `true` | Enable pre-delivery reminders. `false` leaves only the doctrine. |
| `nudges.maxPerTurn` | `2` | Integer 0–5: maximum reminders inserted per human instruction (or per `/goal` round). `0` disables reminders. Caps reminder count, not tokens. |
| `nudges.act` | `true` | Trigger `act` reminders for offers, hand-offs, promises, and plan-only replies. |
| `nudges.stall` | `true` | Trigger `act` reminders for "tested, investigated, or analysed without changing the source", "reported an unsolved problem", and "moved the work to a later round". `false` keeps only the original hand-back reminders. |
| `nudges.goalRounds` | `true` | Treat each `/goal` round's objective as the instruction and check it. `false` inserts no reminders in goal rounds. |
| `nudges.workspaceChanges` | `true` | Read the file summary behind DSH's `workspace/changes` events so shell edits to source/config in a top-level git session count as delivery. `false` disables this path and falls back to tool calls and completion claims; `/push status` shows the workspace-summary line as connected / not observed / off. |
| `nudges.reviewAfterAction` | `true` | Trigger `review` reminders when a reply after real work is unfinished, hedged, or terse. |
| `nudges.locale` | `auto` | Reminder language: `auto` follows whether the human message contains Chinese; or force `zh` / `en`. |
| `command.enabled` | `true` | Register `/push` when a command registry is available (otherwise a diagnostic is logged). |

Unknown keys, wrong types, and out-of-range values fail at load on purpose; a typo in a runtime-behaviour switch should not silently keep the default.

> **Note on the config form:** the plugin has no dependencies, so its schema is a hand-written Standard Schema rather than a native Schemastery graph. Plugin Manager shows this row as `unsupported` and offers no generated form; edit `cordis.patch.yml`, or use `/push quiet` for a quick session-only adjustment.

### Common adjustments

| Goal | Change |
|---|---|
| Fewer reminders right now, this session only | `/push quiet` (immediate; doctrine stays) |
| Pause everything in this session | `/push off` (restore with `/push on`) |
| One reminder per instruction from now on | `nudges: { maxPerTurn: 1 }` |
| Doctrine only, no reminders ever | `nudges: { enabled: false }` or `nudges: { maxPerTurn: 0 }` |
| Keep only the "offer / hand-off" reminders, ignore tested-but-unchanged | `nudges: { stall: false }` |
| No reminders inside `/goal` rounds | `nudges: { goalRounds: false }` |
| Leave subagents untouched | `includeSubagents: false` |
| English doctrine / English reminders | `prompt: { language: en }`, `nudges: { locale: en }` |
| Apply to every model | `models: []` |
| Turn the plugin off entirely | disable it in **Plugins**, or `enabled: false` |

If an edited patch does not take effect automatically, toggle the plugin in **Plugins** or restart DSH.

## How it works

```mermaid
flowchart TB
  subgraph doctrine["Layer 1 — always-on doctrine"]
    D["push:doctrine<br/>system prompt section, order 720"]
  end
  subgraph checkpoint["Layer 2 — turn-stopping checkpoint"]
    H["agent/turn-stopping"]
    L["read new durable events<br/>fold the turn tracker"]
    J{"decide()<br/>signals + budget + guards"}
    R["build localized reminder<br/>with signal labels"]
    S["agent.steer()<br/>same turn, next step"]
  end
  subgraph log["Session log — the only source of truth"]
    E["turn/start · user/message · tool/call<br/>assistant/message · plan/mode · goal/change"]
  end
  D --> E
  E --> H
  H --> L
  L --> J
  J -->|"signal found, budget left"| R
  R --> S
  S --> E
  J -->|"clean / capped / out of scope"| X["turn closes"]
```

- **Doctrine is cheap, general guidance.** It is attached at prompt assembly only when the step's model matches, so non-flash models pay nothing. It shapes every step but cannot force behaviour by itself.
- **The checkpoint is the enforcement point for the nudge.** `agent/turn-stopping` is awaited before the turn boundary commits; calling `agent.steer()` there is the documented way to continue the same turn. Push only uses that public contract.
- **The session log is the source of truth.** A pure fold (`lib/tracker.js`) derives the open turn from durable events: the human instruction (inside a goal round, the round's objective and number), tool calls classed as reads, runs, writes, and delegations, writes sorted by path into source, tests, and notes, the actual changed files in a `workspace/changes` summary relative to the current turn's baseline (including source/config written by a shell in git), final assistant text, plan-mode events, reminder count, work done since the last reminder, the number of earlier goal rounds that delivered no change, and the raw `finish` chunk's reason. Process memory keeps only a per-agent cursor and counters; a reload re-reads from the log. Resume and fork need no separate database.
- **Decisions are explainable.** `lib/decide.js` is a pure function over the folded facts and config. It returns a verdict plus the signal ids. `lib/nudges.js` turns those ids into concrete labels in the reminder and notice summary.
- **No new tools, permissions, or session event types.** Reminders are ordinary user-role messages with a producer source; `lib/push-message.js` builds a frozen notice-form message without importing a Harness package. The plugin writes no files, opens no network connections, and stores no configuration.

Project layout:

```text
dsh-plugin-push/
├── index.js              # entry: doctrine, turn-stopping listener, /push, live status
├── lib/
│   ├── config.js         # hand-written Standard Schema with defaults
│   ├── doctrine.js       # zh/en Push doctrine text
│   ├── model-filter.js   # case-insensitive model-id glob matching
│   ├── tracker.js        # pure fold over durable Session events (including /goal rounds)
│   ├── tools.js          # read / run / write / delegate classes; write targets by path: source / test / note
│   ├── detectors.js      # intent, change requests, deferral, stall and risk signals
│   ├── decide.js         # pure turn-stopping decision and budget
│   ├── nudges.js         # localized reminders + trigger-reason labels
│   └── push-message.js   # frozen notice-form steered message
├── cordis.patch.yml      # bundle row and commented defaults
├── locale/               # Plugin Manager display metadata (en, zh)
├── docs/                 # localized detail documents + feature illustration
├── test/                 # 170 tests, node:test only
├── icon.svg
├── README.md / README.zh.md
├── LICENSE
└── package.json
```

## Development

```bash
node --check index.js   # syntax
node --test             # 170 tests, no framework required
```

The suite covers:

- config validation, defaults, unknown keys, bounds, and language enums;
- model-id globs, provider/model patterns, and escaping;
- tool classification into read, run, write, and delegate classes, and path-based classification of write targets (source / test / note), including README/AGENTS/prose/logs/result folders and the override for explicitly requested docs or test deliverables;
- the event fold, including plan mode, steering messages, subagent `agent-message` tasks, `/goal` round objectives and numbers, stalled-round streaks, the goal wrap-up, `max-tokens` finish reasons, reconciliation with `workspace/changes` summaries plus baseline de-duplication of cumulative summaries, and ignoring summaries polluted by git checkout/switch/pull/stash/restore or archive extraction;
- intent classification, change-request detection, every deferral, stall, and risk signal, false-positive cases (quoted examples, code blocks, negated unfinished mentions, optional extras after verified work, explanation / check / stop / monitoring-style instructions, honest reports of shell-delivered work, ordinary "uncertainty" or "the game was not running", pure version questions, pasted résumé/report polishing), and the promise-to-verify regression;
- the pure turn decision, stage escalation, caps, and feature switches;
- localized reminders, signal labels, summaries, and frozen notice message shape;
- plugin manifest, locales, localized detail documents, SVG validity and size budgets;
- end-to-end wiring against a fake Host: section scoping, first/second reminders, stopping at the cap, fix requests answered with tests only, goal-round reminders and the wrap-up exemption, workspace-changes running before the reattached Push hook, shell-only source edits ending a reminder, shell-only tests/notes still triggering, a git pull importing source still leaving a tested-but-unchanged round, the three `/push status` workspace-summary states and switching the path off with `nudges.workspaceChanges=false`, exactly one Push listener on `agent/turn-stopping` across many turns, sessions, and two plugin reloads, no `act` reminder for a pure question while an unverified "should run" claim still gets a `review`, `/push status`, `/push quiet`, `/push off`, `/push on`, subagent filtering, missing registries, honest failure status, and log-read error containment.

It was also exercised in a live DSH `0.3.0-rc.5` desktop session with `deepseek-flash`: the bundle installed with `application: "applied"`, the doctrine became active, and the turn-stopping hook steered a real reminder during a live turn. That run exposed a false positive in the detector, which led to the quoted-example stripping and tests described above.

A later real `/goal` session exposed a bigger blind spot: eight rounds in a row produced only tests and progress notes, and Push never said a word — it only accepted `source.kind = "user"` instructions, and it counted the shell commands that ran tests as "acted". The 1.1 changes target exactly that session: replaying its log and dozens of other local session logs hits all eight goal rounds, and the five places where the new signals fire elsewhere were each checked and are genuine tested-but-unchanged endings.

1.2 continues with the limits left open then. In top-level git sessions, a source change made through the shell is now recognised from DSH's `workspaceChanges` file summary rather than from the wording of the reply, while shell-only test, note, and log output still does not count as delivery. Path classification now treats README, AGENTS, prose, logs, generated data, and run output as notes or tests, and lets explicitly requested docs or test deliverables count instead of nudging a report-writing goal or treating a rewritten résumé as a code fix. A model that only rewords "next round" or "still unresolved" after a reminder, without naming a concrete blocker, now receives the final reminder. Real-session false positives were fixed too: "uncertainty", "the game was not running", and "you should be able to see the window on screen" are no longer read as unverified claims. Replaying 41 local interactive session logs with 333 stopping points (snapshot of logs written before 2026-12-26 19:25 +08:00, generated benchmark runs excluded; script: `scripts/replay-points.mjs`) corrects an earlier arithmetic error: 1.2.0 actually took reminders from **68 to 54** (not 56), hedge reviews from 16 to 4, and left `analysis_only` / `open_problem` / `deferred_work` stall signals at 12 before and 12 after.

1.3 is the audit and hardening pass on that replay. Reviewing all 14 stopping points whose verdict changed from 1.1 to 1.2 found that the `Harness2-main.zip` evaluation turn in `E-agent` — "the offline commands should run directly" — was a genuine unverified assertion that 1.2's broader hedge regex missed; 1.3 restores that review and keeps this kind of "should run" assertion reviewable even inside a question turn (pure questions still get no `act` reminder). With that restored, the audited replay is **68 to 55**, total hedge reviews **16 to 5**; the full per-stop list is in `%TEMP%\dsh-push-analysis\replay-1.1-to-1.3.md`. `/push status` now includes a workspace-summary line (`connected, N files this turn` / `not observed` / `off`); `nudges.workspaceChanges` can switch the summary path off by itself; and when a shell command in the same turn runs git checkout/switch/pull/stash/restore or extracts an archive, that turn's summary is not counted as delivery. Real top-level git-session injection is still covered only by the fake-Host tests and needs the manual end-to-end check.

1.3.1 filled in open-ended improvement requests ("raise accuracy", "improve quality", "reduce memory", "make X more reliable") and made concrete `/goal` objectives default to asking for a change, excluding explicitly conclusion-only research/evaluation/comparison/summary/monitoring/explanation, stop, retraction, and pure-question goals. 1.4.0 borrows from the co-installed Work Supervisor, Progress Nudge, continue-on-limit-host, and dsh-supervisor: reminders carry unfinished todos and the model's own wording, and Push yields to continuation steers/follow-ups already queued by another plugin.

## FAQ

**Will Push make my agent act without permission?**
No. Push adds no tools and changes no permissions, approval policy, or sandbox. Existing approvals, plan mode, read-only limits, and clarification gates still apply. It only adds guidance and a reminder to finish what the user asked within those boundaries.

**Will it loop forever or burn tokens?**
It cannot loop forever on reminders: `maxPerTurn` caps how many it can steer per human instruction. It does not cap tokens — each reminder buys one more agent step that may make many tool and model calls. Use `/push quiet`, lower `maxPerTurn`, or disable subagents if you are token-sensitive.

**Why did it not fire on my "how do I…" question?**
Pure knowledge and advice questions, small talk, explicit read-only requests, plan mode, and non-matching models are skipped on purpose. Push should not push for edits when the user wanted an explanation.

**Why is a `/goal` round pushed when it only ran tests?**
Inside a goal loop the round's objective is the instruction. As long as the objective is to fix, improve, or implement something, a round that produced only tests, experiments, and notes without changing the source has not delivered. Concrete objectives default to "asks for a change", so an open-ended goal such as "raise accuracy and give a before/after comparison" or "make the framework more reliable" is pushed even without the words fix or implement. The reminder names the round number and how many rounds in a row delivered no change. Monitoring, research, evaluation, comparison, summary, explanation, read-only inspection, stop, or retraction objectives ("wait for the run to finish and report the metrics") are not pushed this way, because checking and reporting are their deliverable.

**I made the change with a shell command — will it be mistaken for "nothing was done"?**
`pwsh` and `bash` calls still count only as "runs"; the plugin does not guess from the command text whether a file was written. In a top-level session working in a git repository, DSH's `workspaceChanges` summary reports the files actually changed this turn, so a source or configuration change made through the shell is recognised without depending on a fixed phrase in the reply. `/push status` shows `Workspace summary: connected, N files this turn`, `not observed`, or `off` when the path is disabled. If the same turn ran git checkout/switch/pull/stash/restore or extracted an archive, the summary may contain externally imported source, so it is not counted as delivery that turn and the status marks it as containing ignored external changes. Non-git directories, subagent sessions, the switch turned off, and older DSH versions without that service still fall back to tool calls and a completion claim such as "replaced X with Y and re-ran the suite"; a future-tense "I will…" does not count. Without a summary, if the change is really done, say directly what changed and give the verification result.

**It fired on a reply that was only describing the rules or quoting an example. Why?**
The detector blanks paired quoted spans, fenced code blocks, and inline code before judging, and ignores negated unfinished mentions such as "no remaining tasks". Unquoted trigger phrases stated as ordinary prose can still match — that trade-off is kept so real deferral is caught. The example is written up in the tests.

**Does it create backups or edit files itself?**
No. The plugin writes no files and runs no tools. Backups, rollback, verification, and lesson recording are requirements in the doctrine and reminders; the agent carries them out with its own tools. Do not rely on a prompt for irreversible data — confirm important backups yourself.

**Where do pause/quiet settings live, and how do I make a permanent change?**
`/push quiet` and `/push off` are process-memory session modes; reload, restart, or a new session resets them. Permanent defaults live in `cordis.patch.yml` on the `push` row.

**How do I change the language?**
`prompt.language` selects the doctrine and `/push` wording (`zh` or `en`). `nudges.locale` selects the reminder language: `auto` follows whether the user's message contains Chinese, or force `zh` / `en`. Plugin Manager details use the DSH locale (`locale/en.json`, `locale/zh.json`).

**Does it conflict with Clarify gate or other plugins?**
No. Push is a separate Host bundle row. Clarify's intent declarations, option questions, and approval gates keep working; Push respects their outcomes. Plan mode and read-only requests are explicitly skipped.

## Limitations

- **Heuristics, not a second judge model.** Whether a reminder fires is decided by deterministic rules over text and session events, not by semantic understanding. Quoted examples and code are excluded, and explicit completion followed only by optional extras is spared, but unquoted trigger phrases in explanatory prose can still match. Conversely, multi-part work that silently skips a required item without saying "remaining/continue/partly" may look complete. Signals are advisory, not proof.
- **Write targets and "asks for a change" are heuristics too.** `tests/`, `bench/`, `evals/`, `runs/`, `executions/`, `rollouts/`, `conftest.py`, `*_test.*`, and grader/bench/eval-named files count as tests; `*.md`/`*.txt` prose, README, AGENTS, `docs/`, `notes/`, `reports/`, `research/`, `*.bak`, logs, jsonl/csv data, and generated results count as notes; everything else counts as source. When the request explicitly asks for docs or tests, the matching note/test writes count as delivery. Whether an instruction "asks for a change" is judged from its verbs and phrasing (fix / implement / deploy, as opposed to explain / check / stop); because pasted résumé or report text can contain technical verbs, editing style words such as compress/polish/refine/example/formal are checked first. Unusual paths or vague wording can still be misjudged — one extra reminder, or one missed tested-but-unchanged round.
- **Shell-write snapshots have session and repository boundaries.** DSH's `workspaceChanges` git snapshots cover top-level sessions whose working directory is inside a git repository. Subagent sessions, non-git directories, older DSH versions, `nudges.workspaceChanges=false`, or an unavailable service still fall back to tool calls and the reply's completion claim, so an unclear report can still draw one reminder. Even with snapshots, gitignored paths are absent from the git diff (captures around file-tool edits still record direct edits), and a summary lists at most 500 files; changes beyond the cap rely on tool-call counts. A shell-only edit to an ignored source file should still be described, with its verification result, in the reply.
- **External-import protection is keyword-based and bounded.** When a shell command in the turn mentions git checkout/switch/pull/stash/restore (also merge/rebase/cherry-pick/reset/clean/clone/am) or archive extraction such as Expand-Archive, unzip, tar extract, 7z x/e, or zipfile/tarfile extraction, the whole turn's `workspaceChanges` summary is treated as untrusted; only direct file-tool writes/edits count as delivery. This stops pulled or extracted source from masking a tested-but-unchanged round, but git or extraction hidden in a nested script, alias, other tool, or assembled string is not recognised. Conversely, a log message or commit text that merely mentions one of those keywords can make the summary look external; that turn then falls back to the more conservative tool-call accounting. Use `nudges.workspaceChanges: false` to disable the summary path entirely.
- **Guidance, not enforcement.** The doctrine and reminders ask the agent to back up, verify, explain, and record lessons. They cannot force it to create a real backup or run a test; a determined model can still ignore them. Irreversible operations need your own safeguards.
- **Token cost is bounded in reminders, not in steps.** One reminder can trigger a long tool/model chain. Subagents are included by default. `/push quiet` and `includeSubagents: false` are the simple cost controls.
- **Terse is a character count.** Fewer than 32 visible characters in the final reply is treated as a possible insufficient explanation. That can add a review step for intentionally tiny answers.
- **Session modes are process-local.** `/push quiet` / `/push off` reset on plugin reload, DSH restart, or a new session.
- **No generated settings form.** The dependency-free Standard Schema makes Plugin Manager show the row as `unsupported`; configuration is through `cordis.patch.yml` or the `/push` commands.
- **Rendered display depends on DSH.** The icon and feature preview are static, text-free SVGs checked for structure and size by tests; visual rendering in your DSH version is not covered by the test suite.

## License

[MIT](LICENSE)

---

Built for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Issues and pull requests are welcome; please include a session log excerpt that shows the behaviour you hit.
