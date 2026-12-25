import test from 'node:test'
import assert from 'node:assert/strict'
import { compileModelFilter, globToRegExp } from '../lib/model-filter.js'

test('default *flash* matches flash ids case-insensitively', () => {
  const matches = compileModelFilter(['*flash*'])
  assert.equal(matches({ provider: 'deepseek-account', model: 'deepseek-flash' }), true)
  assert.equal(matches({ provider: 'deepseek-account', model: 'DeepSeek-V4.1-Flash-1214' }), true)
  assert.equal(matches({ provider: 'x', model: 'flash' }), true)
  assert.equal(matches({ provider: 'deepseek-account', model: 'deepseek-chat' }), false)
  assert.equal(matches({ provider: 'deepseek-account', model: 'deepseek-reasoner' }), false)
})

test('missing or malformed selections never match a non-empty filter', () => {
  const matches = compileModelFilter(['*flash*'])
  assert.equal(matches(undefined), false)
  assert.equal(matches(null), false)
  assert.equal(matches({}), false)
  assert.equal(matches({ model: '' }), false)
  assert.equal(matches({ provider: 'flash-provider' }), false)
})

test('an empty pattern list matches every selection', () => {
  const matches = compileModelFilter([])
  assert.equal(matches({ provider: 'any', model: 'anything' }), true)
  assert.equal(matches(undefined), true)
  assert.equal(compileModelFilter(undefined)(undefined), true)
})

test('patterns containing a slash match provider/model', () => {
  const matches = compileModelFilter(['deepseek-account/*'])
  assert.equal(matches({ provider: 'deepseek-account', model: 'deepseek-flash' }), true)
  assert.equal(matches({ provider: 'other', model: 'deepseek-flash' }), false)
})

test('glob syntax escapes regex metacharacters', () => {
  const matches = compileModelFilter(['model.v4.?'])
  assert.equal(matches({ model: 'model.v4.1' }), true)
  assert.equal(matches({ model: 'modelXv4.1' }), false)
  assert.equal(globToRegExp('a+b').test('a+b'), true)
})
