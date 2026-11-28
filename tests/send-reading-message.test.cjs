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

function loadRestore(chrome) {
  const sandbox = { exports: {}, chrome, Error, String, URL }
  vm.runInNewContext(compiled, sandbox)
  return sandbox.exports.goToReadingMessage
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
  let stylesheet
  const send = loadHelper({
    tabs: {
      sendMessage: async () => {
        if (++sends === 1) throw new Error('Could not establish connection. Receiving end does not exist.')
        return { location: { quote: 'selected', prefix: '', suffix: '' } }
      },
      get: async () => ({ url: 'https://example.com/' }),
    },
    scripting: {
      insertCSS: async (details) => { stylesheet = details },
      executeScript: async (details) => { injection = details },
    },
  })
  const response = await send(1, 'https://example.com/', { type: 'capture-reading-location' })
  assert.equal(response.location.quote, 'selected')
  assert.equal(sends, 2)
  assert.equal(injection.target.tabId, 1)
  assert.equal(injection.target.frameIds[0], 0)
  assert.equal(injection.files[0], 'reading-content.js')
  assert.equal(stylesheet.target.frameIds[0], 0)
  assert.equal(stylesheet.files[0], 'reading-highlight.css')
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
    scripting: {
      insertCSS: async () => {},
      executeScript: async () => { throw new Error('Cannot access this page') },
    },
  })
  await assert.rejects(
    send(1, 'https://example.com/', { type: 'capture-reading-location' }),
    /Chrome may restrict extensions here: Cannot access this page/,
  )
  assert.equal(sends, 1)
})

test('captures and injects in the selected frame rather than the main page', async () => {
  const sentFrames = []
  let injection
  let stylesheet
  const send = loadHelper({
    tabs: {
      sendMessage: async (_tabId, _message, options) => {
        sentFrames.push(options.frameId)
        if (sentFrames.length === 1) throw new Error('Receiving end does not exist')
        return { location: { quote: 'selected', prefix: '', suffix: '' } }
      },
      get: async () => ({ url: 'https://example.com/' }),
    },
    scripting: {
      insertCSS: async (details) => { stylesheet = details },
      executeScript: async (details) => { injection = details },
    },
  })
  await send(1, 'https://example.com/', { type: 'capture-reading-location' }, 7)
  assert.deepEqual(sentFrames, [7, 7])
  assert.equal(injection.target.frameIds[0], 7)
  assert.equal(stylesheet.target.frameIds[0], 7)
})

test('reports stylesheet injection errors without running the script', async () => {
  let scripts = 0
  const send = loadHelper({
    tabs: {
      sendMessage: async () => { throw new Error('Receiving end does not exist') },
      get: async () => ({ url: 'https://example.com/' }),
    },
    scripting: {
      insertCSS: async () => { throw new Error('Styles blocked') },
      executeScript: async () => { scripts++ },
    },
  })
  await assert.rejects(send(1, 'https://example.com/', { type: 'capture-reading-location' }), /Styles blocked/)
  assert.equal(scripts, 0)
})

test('restores a saved frame location after frame IDs change', async () => {
  const calls = []
  const restore = loadRestore({
    webNavigation: { getAllFrames: async () => [
      { frameId: 0, url: 'https://example.com/' },
      { frameId: 9, url: 'https://frame.example/' },
      { frameId: 10, url: 'https://frame.example/' },
    ] },
    tabs: { sendMessage: async (_tabId, message, { frameId }) => {
      calls.push({ frameId, type: message.type, frameUrl: message.frameUrl })
      if (message.type === 'find-reading-location') return { found: frameId === 10, frameUrl: 'https://frame.example/' }
      return { ok: true }
    } },
  })
  const response = await restore(1, 'https://example.com/', { quote: 'selected', prefix: '', suffix: '' }, 'https://frame.example/')
  assert.equal(response.ok, true)
  assert.deepEqual(calls.map((call) => [call.frameId, call.type]), [
    [9, 'find-reading-location'], [10, 'find-reading-location'], [10, 'go-to-reading-location'],
  ])
  assert.equal(calls[2].frameUrl, 'https://frame.example/')
})

test('refuses to restore when matching frames are missing, ambiguous, or inaccessible', async () => {
  let frames = []
  let probe = async () => ({ found: true, frameUrl: 'about:srcdoc' })
  const restore = loadRestore({
    webNavigation: { getAllFrames: async () => frames },
    tabs: { sendMessage: async (_tabId, message) => {
      assert.equal(message.type, 'find-reading-location')
      return probe()
    } },
  })
  const location = { quote: 'selected', prefix: '', suffix: '' }
  const invoke = () => restore(1, 'https://example.com/', location, 'about:srcdoc')
  await assert.rejects(invoke(), /frame could not be found/)
  frames = [{ frameId: 3, url: 'about:srcdoc' }, { frameId: 4, url: 'about:srcdoc' }]
  await assert.rejects(invoke(), /multiple embedded frames/)
  probe = async () => ({ found: false })
  await assert.rejects(invoke(), /text could not be found/)
  probe = async () => ({ error: 'The embedded frame changed' })
  await assert.rejects(invoke(), /frame changed/)
})

test('restores older main-page locations without inspecting frames', async () => {
  let target
  const restore = loadRestore({
    tabs: { sendMessage: async (_tabId, _message, options) => { target = options.frameId; return { ok: true } } },
  })
  await restore(1, 'https://example.com/', { quote: 'selected', prefix: '', suffix: '' }, null)
  assert.equal(target, 0)
})

test('finds a unique passage in a same-origin frame when its URL has changed', async () => {
  const calls = []
  const restore = loadRestore({
    webNavigation: { getAllFrames: async () => [
      { frameId: 0, url: 'https://example.com/' },
      { frameId: 4, url: 'https://frame.example/document?version=2' },
      { frameId: 5, url: 'https://other.example/' },
    ] },
    tabs: { sendMessage: async (_tabId, message, { frameId }) => {
      calls.push({ frameId, type: message.type, frameUrl: message.frameUrl })
      if (message.type === 'find-reading-location') return { found: true, frameUrl: 'https://frame.example/document?version=2' }
      return { ok: true }
    } },
  })
  const response = await restore(1, 'https://example.com/', { quote: 'selected', prefix: '', suffix: '' }, 'https://frame.example/document?version=1')
  assert.equal(response.ok, true)
  assert.deepEqual(calls.map((call) => call.frameId), [4, 4])
  assert.equal(calls[0].frameUrl, undefined)
  assert.equal(calls[1].frameUrl, 'https://frame.example/document?version=2')
})

test('uses the live frame URL when Chrome reports a different URL', async () => {
  const calls = []
  const restore = loadRestore({
    webNavigation: { getAllFrames: async () => [{ frameId: 8, url: 'https://example.com/' }] },
    tabs: { sendMessage: async (_tabId, message, { frameId }) => {
      calls.push({ frameId, frameUrl: message.frameUrl })
      if (message.type === 'find-reading-location') return { found: true, frameUrl: 'about:srcdoc' }
      return { ok: true }
    } },
  })
  await restore(1, 'https://example.com/', { quote: 'selected', prefix: '', suffix: '' }, 'about:srcdoc')
  assert.equal(calls[1].frameUrl, 'about:srcdoc')
})

test('refuses ambiguous or unrelated matches when frame URLs change', async () => {
  let calls = 0
  let returnedUrl = 'https://frame.example/new'
  const restore = loadRestore({
    webNavigation: { getAllFrames: async () => [
      { frameId: 3, url: 'https://frame.example/new' },
      { frameId: 4, url: 'https://frame.example/other' },
    ] },
    tabs: { sendMessage: async () => { calls++; return { found: true, frameUrl: returnedUrl } } },
  })
  const invoke = () => restore(1, 'https://example.com/', { quote: 'selected', prefix: '', suffix: '' }, 'https://frame.example/old')
  await assert.rejects(invoke(), /multiple embedded frames/)
  assert.equal(calls, 2)
  returnedUrl = 'https://unrelated.example/'
  await assert.rejects(invoke(), /text could not be found/)
})
