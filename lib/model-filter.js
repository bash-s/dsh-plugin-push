/**
 * Case-insensitive glob matching for model ids.
 *
 * Patterns without `/` are tested against the model id; patterns containing `/`
 * are tested against `provider/model`. An empty pattern list matches nothing
 * here: callers decide how to treat "no filter configured".
 */

/** Escape one literal character for use inside a regular expression. */
function escapeRegExp(character) {
  return /[.+^${}()|[\]\\]/.test(character) ? `\\${character}` : character
}

/** Compile one glob (`*` any run, `?` one character) into an anchored regex. */
export function globToRegExp(pattern) {
  let source = '^'
  for (const character of pattern.toLowerCase()) {
    if (character === '*') source += '.*'
    else if (character === '?') source += '.'
    else source += escapeRegExp(character)
  }
  source += '$'
  return new RegExp(source)
}

/**
 * Build a predicate over a model selection `{ provider, model }`.
 *
 * @param {string[]} patterns - configured model globs; empty means every model.
 * @returns {(selection: { provider?: string, model?: string } | undefined) => boolean}
 */
export function compileModelFilter(patterns) {
  const list = Array.isArray(patterns)
    ? patterns.filter((pattern) => typeof pattern === 'string' && pattern.trim().length > 0).map((pattern) => pattern.trim())
    : []
  if (list.length === 0) return () => true
  const regexes = list.map(globToRegExp)
  return (selection) => {
    if (selection === null || typeof selection !== 'object') return false
    const model = typeof selection.model === 'string' ? selection.model.trim().toLowerCase() : ''
    if (model.length === 0) return false
    const provider = typeof selection.provider === 'string' ? selection.provider.trim().toLowerCase() : ''
    const candidates = [model]
    if (provider.length > 0) candidates.push(`${provider}/${model}`)
    return regexes.some((regex) => candidates.some((candidate) => regex.test(candidate)))
  }
}
