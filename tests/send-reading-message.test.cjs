const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/send-reading-message.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText

function loadHelper(chrome) {
  const sandbox = { exports: {}, chrome, Error, String }
  vm.runInNewContext(compiled, sandbox)
  return sandbox.exports.sendReadingMessage
}

test('uses the existing listener without injecting again', async () => {
  let injections = 0
  const send = loadHelper({
    tabs: { sendMessage: async () => ({ ok: true }) },
    scripting: { executeScript: async () => { injections++ } },
  })
  const response = await send(1, 'https://example.com/', { type: 'capture-reading-location' })
  assert.equal(response.ok, true)
  assert.equal(injections, 0)
})

test('injects and retries when the page has no listener', async () => {
  let sends = 0
  let injection
  const send = loadHelper({
    tabs: {
      sendMessage: async () => {
        if (++sends === 1) throw new Error('Could not establish connection. Receiving end does not exist.')
        return { location: { quote: 'selected', prefix: '', suffix: '' } }
      },
      get: async () => ({ url: 'https://example.com/' }),
    },
    scripting: { executeScript: async (details) => { injection = details } },
  })
  const response = await send(1, 'https://example.com/', { type: 'capture-reading-location' })
  assert.equal(response.location.quote, 'selected')
  assert.equal(sends, 2)
  assert.equal(injection.target.tabId, 1)
  assert.equal(injection.target.frameIds[0], 0)
  assert.equal(injection.files[0], 'reading-content.js')
})

test('does not inject after navigation or retry unrelated errors', async () => {
  let injections = 0
  const chrome = {
    tabs: {
      sendMessage: async () => { throw new Error('Receiving end does not exist.') },
      get: async () => ({ url: 'https://other.example/' }),
    },
    scripting: { executeScript: async () => { injections++ } },
  }
  const send = loadHelper(chrome)
  await assert.rejects(send(1, 'https://example.com/', { type: 'capture-reading-location' }), /navigated/)
  chrome.tabs.sendMessage = async () => { throw new Error('Tab closed') }
  await assert.rejects(send(1, 'https://example.com/', { type: 'capture-reading-location' }), /Tab closed/)
  assert.equal(injections, 0)
})

test('reports when Chrome blocks injection', async () => {
  let sends = 0
  const send = loadHelper({
    tabs: {
      sendMessage: async () => { sends++; throw new Error('Receiving end does not exist.') },
      get: async () => ({ url: 'https://example.com/' }),
    },
    scripting: { executeScript: async () => { throw new Error('Cannot access this page') } },
  })
  await assert.rejects(
    send(1, 'https://example.com/', { type: 'capture-reading-location' }),
    /Chrome may restrict extensions here: Cannot access this page/,
  )
  assert.equal(sends, 1)
})
