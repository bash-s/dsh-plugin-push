import test from 'node:test'
import assert from 'node:assert/strict'
import { Config, DEFAULTS, validateConfig } from '../lib/config.js'

test('an empty config resolves to the documented defaults', () => {
  const result = validateConfig({})
  assert.deepEqual(result, { value: DEFAULTS })
  assert.deepEqual(validateConfig(undefined).value, DEFAULTS)
  assert.deepEqual(validateConfig(null).value, DEFAULTS)
})

test('partial configs merge with defaults per section', () => {
  const result = validateConfig({
    models: ['*flash*', ' deepseek-v4.1-flash-1214 '],
    includeSubagents: false,
    prompt: { language: 'en', extra: 'Always cite files.' },
    nudges: { maxPerTurn: 1, locale: 'zh' },
    command: { enabled: false },
  })
  assert.equal(result.issues, undefined)
  assert.deepEqual(result.value.models, ['*flash*', 'deepseek-v4.1-flash-1214'])
  assert.equal(result.value.includeSubagents, false)
  assert.deepEqual(result.value.prompt, { enabled: true, language: 'en', extra: 'Always cite files.' })
  assert.deepEqual(result.value.nudges, {
    enabled: true,
    maxPerTurn: 1,
    act: true,
    stall: true,
    goalRounds: true,
    workspaceChanges: true,
    reviewAfterAction: true,
    locale: 'zh',
  })
  assert.equal(result.value.command.enabled, false)
})

test('an empty models list is valid and means every model', () => {
  const result = validateConfig({ models: [] })
  assert.deepEqual(result.value.models, [])
})

test('the schema is exposed as a Standard Schema', () => {
  assert.equal(Config['~standard'].version, 1)
  const result = Config['~standard'].validate({ nudges: { maxPerTurn: 0 } })
  assert.equal(result.value.nudges.maxPerTurn, 0)
})

test('unknown fields are rejected at each level', () => {
  const top = validateConfig({ nudge: {} })
  assert.ok(top.issues.some((issue) => issue.message.includes('unknown config field "nudge"') && issue.path[0] === 'nudge'))
  const prompt = validateConfig({ prompt: { text: 'x' } })
  assert.ok(prompt.issues.some((issue) => issue.path.join('.') === 'prompt.text'))
  const nudges = validateConfig({ nudges: { max: 1 } })
  assert.ok(nudges.issues.some((issue) => issue.path.join('.') === 'nudges.max'))
  const command = validateConfig({ command: { on: true } })
  assert.ok(command.issues.some((issue) => issue.path.join('.') === 'command.on'))
})

test('wrong types are rejected and reported with paths', () => {
  const result = validateConfig({
    enabled: 'yes',
    models: 'flash',
    includeSubagents: 1,
    prompt: [],
    nudges: { enabled: 'true', act: 0, workspaceChanges: 'yes', reviewAfterAction: null, locale: 'fr' },
    command: 'on',
  })
  const paths = result.issues.map((issue) => issue.path.join('.'))
  for (const path of ['enabled', 'models', 'includeSubagents', 'prompt', 'nudges.enabled', 'nudges.act', 'nudges.workspaceChanges', 'nudges.reviewAfterAction', 'nudges.locale', 'command']) {
    assert.ok(paths.includes(path), `missing issue for ${path}`)
  }
})

test('workspaceChanges can be switched off independently', () => {
  assert.equal(validateConfig({}).value.nudges.workspaceChanges, true)
  const result = validateConfig({ nudges: { workspaceChanges: false, stall: true } })
  assert.equal(result.issues, undefined)
  assert.equal(result.value.nudges.workspaceChanges, false)
  assert.equal(result.value.nudges.stall, true)
})

test('model patterns must be non-empty strings', () => {
  assert.ok(validateConfig({ models: ['flash', ''] }).issues.some((issue) => issue.path.join('.') === 'models.1'))
  assert.ok(validateConfig({ models: [42] }).issues.some((issue) => issue.path.join('.') === 'models'))
})

test('maxPerTurn accepts only integers 0..5', () => {
  for (const max of [0, 1, 2, 5]) assert.equal(validateConfig({ nudges: { maxPerTurn: max } }).value.nudges.maxPerTurn, max)
  for (const max of [-1, 6, 1.5, '2', null]) {
    const result = validateConfig({ nudges: { maxPerTurn: max } })
    assert.ok(result.issues.some((issue) => issue.path.join('.') === 'nudges.maxPerTurn'), `expected issue for ${String(max)}`)
  }
})

test('languages and locales are restricted', () => {
  assert.ok(validateConfig({ prompt: { language: 'de' } }).issues.some((issue) => issue.message.includes('zh, en')))
  assert.ok(validateConfig({ nudges: { locale: 'de' } }).issues.some((issue) => issue.message.includes('auto, zh, en')))
})

test('non-object configs are rejected', () => {
  for (const raw of [[], 'x', 42, true]) {
    assert.ok(validateConfig(raw).issues[0].message.includes('config must be an object'))
  }
})
