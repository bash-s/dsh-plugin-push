import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

test('manifest declares a Host-only ESM bundle for this DSH version', () => {
  assert.equal(manifest.name, 'dsh-plugin-push')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.private, undefined)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.5')
  assert.equal(manifest.dependencies, undefined)
  assert.equal(manifest.exports['.'], './index.js')
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
  assert.ok(manifest.files.includes('index.js'))
  assert.ok(manifest.files.includes('lib'))
  assert.ok(manifest.files.includes('cordis.patch.yml'))
  assert.ok(manifest.files.includes('icon.svg'))
  assert.ok(manifest.files.includes('locale/*.json'))
  assert.ok(manifest.files.includes('docs'))
  assert.ok(manifest.files.includes('README.md'))
  assert.ok(manifest.files.includes('README.zh.md'))
  assert.ok(manifest.files.includes('LICENSE'))
})

test('all runtime and display files exist', () => {
  for (const path of [
    'index.js', 'cordis.patch.yml', 'icon.svg', 'LICENSE', 'README.md', 'README.zh.md',
    'locale/en.json', 'locale/zh.json', 'docs/DETAIL.md', 'docs/DETAIL.zh.md', 'docs/preview.svg',
  ]) {
    assert.ok(statSync(join(root, path)).isFile(), path)
  }
})

test('locales have distinct titles, descriptions, and localized detail documents', () => {
  const en = JSON.parse(readFileSync(join(root, 'locale/en.json'), 'utf8'))
  const zh = JSON.parse(readFileSync(join(root, 'locale/zh.json'), 'utf8'))
  assert.ok(en.meta.title.length > 3)
  assert.ok(en.meta.description.length > 120)
  assert.ok(zh.meta.title.length > 1)
  assert.ok(zh.meta.description.length > 120)
  assert.notEqual(en.meta.title, zh.meta.title)
  assert.notEqual(en.meta.description, zh.meta.description)
  assert.equal(en.meta.detail, 'docs/DETAIL.md')
  assert.equal(zh.meta.detail, 'docs/DETAIL.zh.md')
  for (const locale of [en, zh]) {
    assert.match(locale.meta.description, /\/push/)
    assert.match(locale.meta.description, /cordis\.patch\.yml/)
    assert.match(locale.meta.description, /includeSubagents/)
    assert.ok(statSync(join(root, locale.meta.detail)).isFile())
  }
})

test('each detail document is exactly one image line pointing at an existing adjacent preview', () => {
  for (const [path, altPrefix] of [['docs/DETAIL.md', 'Push turns'], ['docs/DETAIL.zh.md', 'Push 把']]) {
    const lines = readFileSync(join(root, path), 'utf8').trim().split(/\r?\n/)
    assert.equal(lines.length, 1, `${path} must contain exactly one image line`)
    const match = /^!\[([^\]]+)\]\(([^)]+)\)$/.exec(lines[0])
    assert.ok(match, `${path} must be a markdown image`)
    assert.ok(match[1].startsWith(altPrefix), `${path} alt text`)
    assert.equal(match[2], 'preview.svg')
    assert.ok(statSync(join(root, 'docs', match[2])).isFile())
  }
})

test('feature preview is a self-contained, text-free 640x300 SVG within the size budget', () => {
  const path = join(root, 'docs/preview.svg')
  assert.ok(statSync(path).size < 1024 * 1024)
  const svg = readFileSync(path, 'utf8')
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="640" height="300" viewBox="0 0 640 300"/)
  assert.match(svg, /<\/svg>\s*$/)
  for (const forbidden of ['<script', 'onload', 'onclick', '<style', '<image', '<foreignObject', '<text', 'href=']) {
    assert.ok(!svg.includes(forbidden), `preview must not contain ${forbidden}`)
  }
})

test('icon is a small, self-contained, text-free SVG', () => {
  const path = join(root, 'icon.svg')
  assert.ok(statSync(path).size < 256 * 1024)
  const svg = readFileSync(path, 'utf8')
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="36" height="36" viewBox="0 0 36 36"/)
  assert.match(svg, /<\/svg>\s*$/)
  for (const forbidden of ['<script', 'onload', 'onclick', '<style', '<image', '<foreignObject', '<text', 'href=']) {
    assert.ok(!svg.includes(forbidden), `icon must not contain ${forbidden}`)
  }
  assert.ok(!/\sopacity\s*=/.test(svg), 'icon strokes stay full-opacity like the neighbouring plugin icons')
  assert.ok(svg.includes('#3D9B90') && svg.includes('#E0A458') && svg.includes('#FFFFFF') === false, 'teal outlines with an amber accent; no white check on amber')
})

test('bundle patch inserts exactly the push row', () => {
  const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /- insert:\s*\n\s*- id: push\s*\n\s*name: dsh-plugin-push/)
  assert.match(patch, /models:\s*\n\s*- '\*flash\*'/)
})
