/**
 * Hand-written config schema and normalizer for dsh-plugin-push.
 *
 * The plugin has no runtime dependencies, so it exports a Standard Schema
 * object, which is what Cordis validates the row config with. Every field is
 * optional, unknown keys are rejected, and invalid values fail plugin load
 * instead of silently keeping a default.
 */

export const CONFIG_LANGUAGES = ['zh', 'en']
export const NUDGE_LOCALES = ['auto', 'zh', 'en']

export const DEFAULTS = {
  enabled: true,
  models: ['*flash*'],
  includeSubagents: true,
  prompt: { enabled: true, language: 'zh', extra: '' },
  nudges: {
    enabled: true,
    maxPerTurn: 2,
    act: true,
    stall: true,
    goalRounds: true,
    workspaceChanges: true,
    reviewAfterAction: true,
    locale: 'auto',
  },
  command: { enabled: true },
}

const TOP_LEVEL_KEYS = ['enabled', 'models', 'includeSubagents', 'prompt', 'nudges', 'command']
const PROMPT_KEYS = ['enabled', 'language', 'extra']
const NUDGE_KEYS = ['enabled', 'maxPerTurn', 'act', 'stall', 'goalRounds', 'workspaceChanges', 'reviewAfterAction', 'locale']
const COMMAND_KEYS = ['enabled']

/**
 * Validate and normalize one raw config object.
 *
 * @param {unknown} raw - the row's `config` from cordis.patch.yml.
 * @returns {{ value: object } | { issues: Array<{ message: string, path?: Array<string | number> }> }}
 */
export function validateConfig(raw) {
  const issues = []
  const config = raw === undefined || raw === null ? {} : raw
  if (typeof config !== 'object' || Array.isArray(config)) {
    return { issues: [{ message: 'config must be an object' }] }
  }

  const checkKeys = (object, allowed, path) => {
    for (const key of Object.keys(object)) {
      if (!allowed.includes(key)) issues.push({ message: `unknown config field "${key}"`, path: [...path, key] })
    }
  }
  const expectBoolean = (value, path, fallback) => {
    if (value === undefined) return fallback
    if (typeof value !== 'boolean') {
      issues.push({ message: 'expected a boolean', path })
      return fallback
    }
    return value
  }
  const expectString = (value, path, fallback) => {
    if (value === undefined) return fallback
    if (typeof value !== 'string') {
      issues.push({ message: 'expected a string', path })
      return fallback
    }
    return value
  }
  const expectEnum = (value, allowed, path, fallback) => {
    if (value === undefined) return fallback
    if (!allowed.includes(value)) {
      issues.push({ message: `expected one of ${allowed.join(', ')}`, path })
      return fallback
    }
    return value
  }
  const expectObject = (value, path) => {
    if (value === undefined) return undefined
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      issues.push({ message: 'expected an object', path })
      return undefined
    }
    return value
  }

  checkKeys(config, TOP_LEVEL_KEYS, [])

  const resolved = {
    enabled: expectBoolean(config.enabled, ['enabled'], DEFAULTS.enabled),
    models: [...DEFAULTS.models],
    includeSubagents: expectBoolean(config.includeSubagents, ['includeSubagents'], DEFAULTS.includeSubagents),
    prompt: { ...DEFAULTS.prompt },
    nudges: { ...DEFAULTS.nudges },
    command: { ...DEFAULTS.command },
  }

  if (config.models !== undefined) {
    if (!Array.isArray(config.models) || config.models.some((item) => typeof item !== 'string')) {
      issues.push({ message: 'expected an array of strings', path: ['models'] })
    } else {
      const models = []
      config.models.forEach((pattern, index) => {
        const trimmed = pattern.trim()
        if (trimmed.length === 0) {
          issues.push({ message: 'model pattern must not be empty', path: ['models', index] })
        } else {
          models.push(trimmed)
        }
      })
      resolved.models = models
    }
  }

  const prompt = expectObject(config.prompt, ['prompt'])
  if (prompt !== undefined) {
    checkKeys(prompt, PROMPT_KEYS, ['prompt'])
    resolved.prompt.enabled = expectBoolean(prompt.enabled, ['prompt', 'enabled'], DEFAULTS.prompt.enabled)
    resolved.prompt.language = expectEnum(prompt.language, CONFIG_LANGUAGES, ['prompt', 'language'], DEFAULTS.prompt.language)
    resolved.prompt.extra = expectString(prompt.extra, ['prompt', 'extra'], DEFAULTS.prompt.extra)
  }

  const nudges = expectObject(config.nudges, ['nudges'])
  if (nudges !== undefined) {
    checkKeys(nudges, NUDGE_KEYS, ['nudges'])
    resolved.nudges.enabled = expectBoolean(nudges.enabled, ['nudges', 'enabled'], DEFAULTS.nudges.enabled)
    resolved.nudges.act = expectBoolean(nudges.act, ['nudges', 'act'], DEFAULTS.nudges.act)
    resolved.nudges.stall = expectBoolean(nudges.stall, ['nudges', 'stall'], DEFAULTS.nudges.stall)
    resolved.nudges.goalRounds = expectBoolean(nudges.goalRounds, ['nudges', 'goalRounds'], DEFAULTS.nudges.goalRounds)
    resolved.nudges.workspaceChanges = expectBoolean(
      nudges.workspaceChanges,
      ['nudges', 'workspaceChanges'],
      DEFAULTS.nudges.workspaceChanges,
    )
    resolved.nudges.reviewAfterAction = expectBoolean(
      nudges.reviewAfterAction,
      ['nudges', 'reviewAfterAction'],
      DEFAULTS.nudges.reviewAfterAction,
    )
    resolved.nudges.locale = expectEnum(nudges.locale, NUDGE_LOCALES, ['nudges', 'locale'], DEFAULTS.nudges.locale)
    if (nudges.maxPerTurn !== undefined) {
      const max = nudges.maxPerTurn
      if (typeof max !== 'number' || !Number.isInteger(max) || max < 0 || max > 5) {
        issues.push({ message: 'expected an integer between 0 and 5', path: ['nudges', 'maxPerTurn'] })
      } else {
        resolved.nudges.maxPerTurn = max
      }
    }
  }

  const command = expectObject(config.command, ['command'])
  if (command !== undefined) {
    checkKeys(command, COMMAND_KEYS, ['command'])
    resolved.command.enabled = expectBoolean(command.enabled, ['command', 'enabled'], DEFAULTS.command.enabled)
  }

  return issues.length > 0 ? { issues } : { value: resolved }
}

/** Standard Schema v1 entry point consumed by the Cordis plugin loader. */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-plugin-push',
    validate: validateConfig,
  },
}

export default Config
