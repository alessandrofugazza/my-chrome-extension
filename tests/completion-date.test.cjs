const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/completion-date.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const helpers = {}
vm.runInNewContext(compiled, { exports: helpers })

test('saves the local day and displays a stored date without a time-zone shift', () => {
  const previousZone = process.env.TZ
  process.env.TZ = 'America/Los_Angeles'
  try {
    assert.equal(helpers.localCompletionDate(new Date('2025-01-02T00:30:00Z')), '2025-01-01')
    assert.equal(helpers.formatCompletionDate('2025-01-02'), new Date(2025, 0, 2).toLocaleDateString())
  } finally {
    if (previousZone === undefined) delete process.env.TZ
    else process.env.TZ = previousZone
  }
})
