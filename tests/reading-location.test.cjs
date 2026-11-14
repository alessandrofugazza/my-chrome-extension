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
  assert.equal(findReadingLocation(text, {
    quote: 'The saved passage',
    prefix: 'Old introduction. ',
    suffix: ' follows.',
  }), text.indexOf('The saved passage'))
})

test('uses surrounding text to choose between repeated passages', () => {
  const text = 'First: repeated text. Second: repeated text.'
  assert.equal(findReadingLocation(text, {
    quote: 'repeated text',
    prefix: 'Second: ',
    suffix: '.',
  }), text.lastIndexOf('repeated text'))
})

test('does not navigate to a missing or ambiguous passage', () => {
  assert.equal(findReadingLocation('the page changed', {
    quote: 'missing', prefix: '', suffix: '',
  }), null)
  assert.equal(findReadingLocation('same same', {
    quote: 'same', prefix: '', suffix: '',
  }), null)
  assert.equal(findReadingLocation('anything', {
    quote: '', prefix: '', suffix: '',
  }), null)
})
