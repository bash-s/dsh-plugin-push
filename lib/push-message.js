/**
 * Build the user-role message that carries a steered reminder.
 *
 * It mirrors dsh-llm's createUserMessage shape (identity, role, frozen content,
 * producer source) without importing a Harness package, so the bundle stays
 * dependency-free. `source.kind = 'push'` marks it as non-human input; DSH's
 * Chat renders it as a collapsed context notice, not as a message from the user.
 */

import { randomUUID } from 'node:crypto'
import { PUSH_SOURCE_KIND } from './tracker.js'

/** Bound a notice summary to the recorded 120-character contract. */
function boundSummary(summary) {
  const chars = Array.from(typeof summary === 'string' ? summary : '')
  return chars.length <= 120 ? chars.join('') : `${chars.slice(0, 119).join('')}…`
}

/**
 * @param {string} text model-facing reminder.
 * @param {{ summary?: string, kind?: string, stage?: number }} [meta]
 */
export function createPushMessage(text, meta = {}) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({
      kind: PUSH_SOURCE_KIND,
      form: 'notice',
      summary: boundSummary(meta.summary ?? 'Push reminder'),
      ...(meta.kind === undefined ? {} : { nudge: meta.kind }),
      ...(meta.stage === undefined ? {} : { stage: meta.stage }),
    }),
  })
}
