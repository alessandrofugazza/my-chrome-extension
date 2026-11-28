const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/background.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText

function loadBackground({ get, query, setBadgeText, supabase }) {
  const listeners = {}
  const warnings = []
  const errors = []
  const chrome = {
    contextMenus: { onClicked: { addListener: () => {} } },
    tabs: {
      get,
      query,
      onActivated: { addListener: (handler) => { listeners.activated = handler } },
      onUpdated: { addListener: (handler) => { listeners.updated = handler } },
    },
    action: { setBadgeText, setBadgeBackgroundColor: async () => {} },
    runtime: {
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: (handler) => { listeners.message = handler } },
    },
  }
  vm.runInNewContext(compiled, {
    exports: {},
    chrome,
    Error,
    console: {
      warn: (...args) => warnings.push(args),
      error: (...args) => errors.push(args),
    },
    require: (name) => {
      if (name === './supabase') return { supabase }
      if (name === './send-reading-message') return {}
      throw new Error(`Unexpected import: ${name}`)
    },
  })
  return { listeners, warnings, errors }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

test('handles a tab disappearing before activation lookup', async () => {
  const { listeners, warnings, errors } = loadBackground({
    get: async () => { throw new Error('No tab with id: 123.') },
  })
  listeners.activated({ tabId: 123 })
  await settle()
  assert.equal(warnings.length, 1)
  assert.equal(errors.length, 0)
})

test('handles a tab disappearing while clearing a badge on a non-web page', async () => {
  const { listeners, warnings, errors } = loadBackground({
    setBadgeText: async () => { throw new Error('No tab with id: 123.') },
  })
  listeners.updated(123, { status: 'complete' }, { url: 'chrome://settings' })
  await settle()
  assert.equal(warnings.length, 1)
  assert.equal(errors.length, 0)
})

test('reports unexpected failures from activation and badge refresh', async () => {
  const failure = new Error('Unexpected failure')
  const { listeners, warnings, errors } = loadBackground({
    get: async () => { throw failure },
    query: async () => { throw failure },
  })
  listeners.activated({ tabId: 123 })
  listeners.message({ type: 'refresh-badge' })
  await settle()
  assert.equal(warnings.length, 0)
  assert.equal(errors.length, 2)
  assert.equal(errors[0][1], failure)
  assert.equal(errors[1][1], failure)
})
