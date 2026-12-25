# dsh-plugin-push

**Your flash agent stops at telling you what to change. Push makes it stay and finish the job.**

[![version](https://img.shields.io/badge/version-1.0.0-blue)](package.json)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.3.x-8A2BE2)](https://github.com/deepseek-ai/deepseek-harness)
[![tests](https://img.shields.io/badge/tests-86%20passing-brightgreen)](test/)
[![dependencies](https://img.shields.io/badge/dependencies-0-success)](package.json)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that turns *"you can fix this by…"* into *"I fixed it, verified it, and here is how to roll it back."*

It targets a concrete failure mode: a fast model does the reading, writes a confident plan or asks *"Would you like me to go ahead?"*, then ends the turn. The human is left to do the work, decode the jargon, guess whether anything was tested, and remember the lesson for next time. Push puts the working standard back in front of the model — and, at the exact moment a turn would close on talk alone, gives it one more step to actually act.

English | [中文](README.zh.md)

---

## The problem

> "I'd suggest updating the timeout in `config.yml`."
> "You can run `npm test` yourself to verify."
> "If you'd like, I can make those changes for you."

These replies are polite, often technically correct, and nearly useless to the person who asked for the problem to be solved.

Three things go wrong at once:

1. **Explaining is cheaper than doing.** Writing a plan feels like progress, so the model stops there and saves itself the risky part: editing, running, checking the result.
2. **The human cannot easily judge the hand-off.** Someone with little technical background cannot tell whether the suggestion is safe, complete, or the best option — and asking "shall I?" returns the decision to the person least able to make it.
3. **The lesson evaporates.** A pitfall hit today is forgotten tomorrow, because it lived only in one transcript instead of the project's notes.

"Be proactive" in a system prompt is a good start, but it is still only a suggestion, easiest to forget at the end of a long turn. The place that matters is the **stopping point itself**.

## The idea: push at the stopping point

DeepSeek Harness has a checkpoint designed for exactly this. `agent/turn-stopping` fires after the model's reply has settled and before the turn closes. A listener can call `agent.steer()` to put a message back into the same turn; the model then has to answer it before the turn can end.

Push uses that checkpoint in two layers:

1. **A doctrine that is always there.** For matching models, a system-prompt section states what good work means: act, recommend and proceed, back up, verify, explain plainly, improve on the request, record the lesson.
2. **A reminder, only when the first pass stopped short.** Push reads the turn's durable session log. When the reply only offered a plan, asked permission, handed steps back to the user, promised to act without doing it, or — after real edits — was terse, hedged, or admitted it was unfinished, Push steers one short, specific reminder into the same turn. The model gets another step to act, verify, and explain.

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

## What the agent is asked to do

The doctrine is deliberately short enough to stay in context, and concrete enough to check oneself against.

| Principle | What it means in practice |
|---|---|
| **Act first** | Once the goal is understood and the facts are checked, use the available tools and permissions to finish every safe step and verify it. "I suggest…", "You can…", "Shall I…?" is not delivery. Pure Q&A, explicit advice/review requests, plan mode, and read-only limits are respected. |
| **Recommend, then proceed** | For a vague request: investigate, choose the safest effective approach, do it, and state the assumption and reason in a sentence or two. Ask only for irreversible, costly, or personal decisions — two or three options, consequences, recommendation first. |
| **Reversibility before velocity** | Prefer a Git branch, commit, or transaction. Otherwise copy each file to be changed into a timestamped backup (for example `.push-backups/`). Confirm the recovery path for risky operations, databases, and system settings. Never claim a backup, test, or rollback that was not really done. |
| **Verify before saying done** | Run the relevant checks or tests and read the output; fix failures. If something cannot be verified, say why and what the impact is. "Should be fine" is not a test result. |
| **Explain so the human can choose** | Reply in the user's language: result first and what it means for them, then why this approach and its trade-offs. Explain jargon. When options exist, put the recommended one first with cost and benefit. If a choice was made for the user, say what, why, and how to switch back. |
| **Improve on the user's idea** | Treat the stated goal as the baseline: find and remove hidden risks and edge cases, or propose a better way and explain it — without quietly changing what the user actually wants. Ideas beyond authorization become options. |
| **Record the lesson** | Gaps and reusable lessons belong briefly and concretely in the project's `AGENTS.md` (or a note under `docs/`), not only in the chat transcript. |

Chinese is the default doctrine language; set `prompt.language: "en"` for English, and add house rules with `prompt.extra`.

## Features

| | |
|---|---|
| 🎯 **Scoped to flash models** | Applies to model ids matching `*flash*` by default (`deepseek-flash`, `deepseek-v4.1-flash-1214`, …). Globs are configurable and case-insensitive; `[]` covers every model. |
| 📜 **Always-on doctrine** | System-prompt section `push:doctrine` (order 720) carries the seven working principles above. Chinese or English, with optional `prompt.extra`. |
| 🧭 **Action reminders** | `offers_to_act`, `hands_work_to_user`, `promise_without_action`, and `plan_only` trigger an `act` reminder that asks for real tool calls, a rollback path, verified results, and — if truly blocked — the concrete blocker with recommended options. |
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
| **1.0.x** (this checkout) | `^0.3.0-rc.5` | none | 86 passing (`node --test`) |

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
- `/push status` reports the current model as matching, `已注册生效` / `registered and active` for the doctrine, attached reminders, and `0` reminders fired so far.
- Give the agent an actionable task that it only *investigates* and then answers with a plan or "shall I?". Before the turn closes, a collapsed notice should appear with `[Push 提醒 1/2]` (English: `[Push check 1/2]`), and the same turn should continue with the agent acting on it.

## Usage

### `/push` commands

| Command | Effect |
|---|---|
| `/push` or `/push status` | Shows whether this session is active, quiet, or paused; whether the model matches; whether the doctrine really registered and the reminder listener really attached; and how many reminders fired this session in this process, with the latest kind, stage, and signals. |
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
  C -->|"plan / offer / hand-off / promise"| E["act reminder steered"]
  C -->|"after work: unfinished / hedged / terse"| F["review reminder steered"]
  E --> G["Same turn, next step<br/>act, verify, explain"]
  F --> G
  G --> C
  C -.->|"maxPerTurn reached"| D
```

### What triggers a reminder

Push inspects only the open turn's durable events: the latest human instruction, its tool calls, the final assistant reply, plan-mode state, earlier reminders, and the stream's finish reason.

| Signal | Verdict | What the reminder asks |
|---|---|---|
| `offers_to_act` — only offering or asking permission ("If you'd like, I can…", "Should I…?") | `act` | Stop offering. If the user wants a result and the next step is within your tools and authority, do it now; make it reversible first, then verify and report. |
| `hands_work_to_user` — "You can edit…", "Please run…", "Next, you…" | `act` | The user asked for the outcome, not homework. Do the step yourself or name the concrete blocker. |
| `promise_without_action` — "I'll do that now", "Let me fix it" without a tool call | `act` | Stop promising. Call the tool in this step and report verified results. |
| `plan_only` — a plan or numbered procedure with no action-type tool call | `act` | Execute the plan you already wrote; if the user only wanted advice or review, deliver that final answer with its evidence. |
| `unfinished` — TODO, "only part is done", "not yet implemented", remaining work | `review` | Finish what can be finished, or state plainly what is blocked and why. |
| `hedge` — "should be fine", "might still have issues", "not tested", uncertain conclusions | `review` | Run the relevant check or test and read the result; if verification is impossible, explain why and the impact. |
| `terse` — fewer than 32 visible characters in the final reply | `review` | Explain in plain language what changed, why, what it means for the user, how to roll back, and whether anything remains. |

The reminder text also says what was observed — for example "本轮你只做了只读调查，还没有实际改动或执行" or "本轮你做过一些操作，但收尾仍把后续留给了用户或在征求同意" — followed by the specific trigger labels.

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
- **The user turned it down for this session** — `/push quiet` or `/push off`.
- **Real work is complete, followed only by an optional extra or aftercare** — "I've fixed it and all 12 tests pass. If you'd like, I can also run a regression suite." / "All done — you can open the page to view it." Offers to *continue remaining requested work* still count.
- **The reply only quotes examples or code** — paired quoted spans, fenced code blocks, and inline code are blanked before judgement. Negated mentions such as "there are no remaining tasks" or "没有未完成的 TODO" are not treated as admissions.
- **The turn ended in tool calls with no final text**, was cancelled, hit the output-token ceiling (the recorded `max-tokens` finish reason is read), or the session log could not be read. Diagnostics are logged; the turn is never broken.

### Budget and loop control

`maxPerTurn` bounds how many reminders the plugin inserts for one human instruction — default **2**. Once reached, the plugin stops for that instruction segment; a new human message (including mid-turn steering) starts a new segment.

It does **not** bound what one reminder costs. Each reminder gives the agent another step, and that step can run a chain of tool calls and several model requests. There is no token cap inside the extra step. After a reminder, a `review` is repeated only when the agent actually did new work; an agent that merely rewords its reply does not start a review loop.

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
      maxPerTurn: 2            # 0–5 reminders per human instruction
      act: true                # offers / hand-offs / promises / plan only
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
| `nudges.maxPerTurn` | `2` | Integer 0–5: maximum reminders inserted per human instruction. `0` disables reminders. Caps reminder count, not tokens. |
| `nudges.act` | `true` | Trigger `act` reminders for offers, hand-offs, promises, and plan-only replies. |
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
    E["turn/start · user/message · tool/call<br/>assistant/message · plan/mode"]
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
- **The session log is the source of truth.** A pure fold (`lib/tracker.js`) derives the open turn from durable events: human instruction, action vs read-only tool calls, final assistant text, plan-mode events, reminder count, work done since the last reminder, and the raw `finish` chunk's reason. Process memory keeps only a per-agent cursor and counters; a reload re-reads from the log. Resume and fork need no separate database.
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
│   ├── tracker.js        # pure fold over durable Session events
│   ├── tools.js          # read-only / bookkeeping vs action tool classes
│   ├── detectors.js      # intent, deferral and risk signals
│   ├── decide.js         # pure turn-stopping decision and budget
│   ├── nudges.js         # localized reminders + trigger-reason labels
│   └── push-message.js   # frozen notice-form steered message
├── cordis.patch.yml      # bundle row and commented defaults
├── locale/               # Plugin Manager display metadata (en, zh)
├── docs/                 # localized detail documents + feature illustration
├── test/                 # 86 tests, node:test only
├── icon.svg
├── README.md / README.zh.md
├── LICENSE
└── package.json
```

## Development

```bash
node --check index.js   # syntax
node --test             # 86 tests, no framework required
```

The suite covers:

- config validation, defaults, unknown keys, bounds, and language enums;
- model-id globs, provider/model patterns, and escaping;
- tool classification for read-only, bookkeeping, and mutating/executing tools;
- the event fold, including plan mode, steering messages, subagent `agent-message` tasks, and `max-tokens` finish reasons;
- intent classification, every deferral and risk signal, false-positive cases (quoted examples, code blocks, negated unfinished mentions, optional extras after verified work), and the promise-to-verify regression;
- the pure turn decision, stage escalation, caps, and feature switches;
- localized reminders, signal labels, summaries, and frozen notice message shape;
- plugin manifest, locales, localized detail documents, SVG validity and size budgets;
- end-to-end wiring against a fake Host: section scoping, first/second reminders, stopping at the cap, `/push status`, `/push quiet`, `/push off`, `/push on`, subagent filtering, missing registries, honest failure status, and log-read error containment.

It was also exercised in a live DSH `0.3.0-rc.5` desktop session with `deepseek-flash`: the bundle installed with `application: "applied"`, the doctrine became active, and the turn-stopping hook steered a real reminder during a live turn. That run exposed a false positive in the detector, which led to the quoted-example stripping and tests described above.

## FAQ

**Will Push make my agent act without permission?**
No. Push adds no tools and changes no permissions, approval policy, or sandbox. Existing approvals, plan mode, read-only limits, and clarification gates still apply. It only adds guidance and a reminder to finish what the user asked within those boundaries.

**Will it loop forever or burn tokens?**
It cannot loop forever on reminders: `maxPerTurn` caps how many it can steer per human instruction. It does not cap tokens — each reminder buys one more agent step that may make many tool and model calls. Use `/push quiet`, lower `maxPerTurn`, or disable subagents if you are token-sensitive.

**Why did it not fire on my "how do I…" question?**
Pure knowledge and advice questions, small talk, explicit read-only requests, plan mode, and non-matching models are skipped on purpose. Push should not push for edits when the user wanted an explanation.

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
