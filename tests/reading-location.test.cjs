const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/reading-location.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } })
const sandbox = { exports: {} }
vm.runInNewContext(compiled.outputText, sandbox)
const { findReadingLocation } = sandbox.exports

test('finds a passage even when surrounding text changes', () => {
  const text = 'An updated introduction. The saved passage follows.'
  const match = findReadingLocation(text, {
    quote: 'The saved passage',
    prefix: 'Old introduction. ',
    suffix: ' follows.',
  })
  assert.equal(match.start, text.indexOf('The saved passage'))
  assert.equal(match.end, match.start + 'The saved passage'.length)
})

test('uses surrounding text to choose between repeated passages', () => {
  const text = 'First: repeated text. Second: repeated text.'
  assert.equal(findReadingLocation(text, {
    quote: 'repeated text',
    prefix: 'Second: ',
    suffix: '.',
  }).start, text.lastIndexOf('repeated text'))
})

test('does not navigate to a missing or ambiguous passage', () => {
  assert.equal(findReadingLocation('the page changed', {
    quote: 'missing', prefix: '', suffix: '',
  }).status, 'missing')
  assert.equal(findReadingLocation('same same', {
    quote: 'same', prefix: '', suffix: '',
  }).status, 'ambiguous')
  assert.equal(findReadingLocation('anything', {
    quote: '', prefix: '', suffix: '',
  }).status, 'missing')
})

test('finds the start of a long selection when its remainder changes', () => {
  const anchor = 'A unique passage '.repeat(12)
  const text = `Before ${anchor}changed ending`
  const location = { quote: `${anchor}old ending`, prefix: '', suffix: '' }
  const match = findReadingLocation(text, location)
  assert.equal(match.status, 'found')
  assert.equal(match.start, 7)
  assert.equal(match.end, 207)
})

test('prefers the full selection when its beginning occurs more than once', () => {
  const anchor = 'A unique passage '.repeat(12)
  const quote = `${anchor}original ending`
  const text = `${anchor}other ending ${quote}`
  const match = findReadingLocation(text, { quote, prefix: '', suffix: '' })
  assert.equal(match.start, text.lastIndexOf(quote))
  assert.equal(match.end, text.length)
})

test('does not use a partial anchor when it is repeated or the quote is short', () => {
  const anchor = 'A unique passage '.repeat(12)
  assert.equal(findReadingLocation(`${anchor}new ${anchor}new`, {
    quote: `${anchor}old`, prefix: '', suffix: '',
  }).status, 'ambiguous')
  assert.equal(findReadingLocation('short changed', {
    quote: 'short original', prefix: '', suffix: '',
  }).status, 'missing')
})
