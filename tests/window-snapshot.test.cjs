const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const { webcrypto } = require('node:crypto')

const source = fs.readFileSync(path.join(__dirname, '../src/window-snapshot.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText

function harness(initialWindows) {
  const listeners = new Set()
  const nativeCalls = []
  const createdWindows = []
  const createAttempts = []
  const createdTabs = []
  const updatedTabs = []
  const updatedWindows = []
  const groups = []
  const tabWindows = new Map()
  const events = []
  let saved
  let nextId = 100
  let windows = initialWindows
  let failTab = false
  let createError
  let nameError
  let currentWindowId
  const dispatch = (message, sender) => {
    let response
    for (const listener of listeners) listener(message, sender, (value) => { response = value })
    return response
  }
  const chrome = {
    runtime: {
      getURL: (file) => `chrome-extension://test/${file}`,
      onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
      sendNativeMessage: async (_host, message) => {
        nativeCalls.push(message.action)
        if (message.action === 'save') { saved = message.snapshot; return { path: 'windows.json' } }
        if (message.action === 'load') return { snapshot: saved }
        throw new Error('Unexpected native call')
      },
    },
    windows: {
      getAll: async () => windows,
      create: async (properties) => {
        createAttempts.push(properties)
        if (createError) {
          const error = createError(properties)
          if (error) throw new Error(error)
        }
        const id = nextId++
        const tabId = nextId++
        currentWindowId = id
        tabWindows.set(tabId, id)
        createdWindows.push({ id, ...properties })
        return { id, tabs: [{ id: tabId }] }
      },
      update: async (id, properties) => { updatedWindows.push({ id, ...properties }) },
    },
    tabs: {
      create: async (properties) => {
        if (properties.url.startsWith('chrome-extension://test/window-bridge.html?')) {
          const sender = { url: properties.url, tab: { windowId: properties.windowId } }
          const token = new URL(properties.url).searchParams.get('token')
          setImmediate(() => {
            const ready = dispatch({ type: 'window-bridge-ready', token }, sender)
            if (ready.request.action === 'set-name') events.push(`name:${ready.request.name}`)
            const result = ready.request.action === 'get-name'
              ? { name: `Window ${properties.windowId}` }
              : nameError?.(ready.request.name)
                ? { error: nameError(ready.request.name) }
                : { name: ready.request.name }
            dispatch({ type: 'window-bridge-complete', token, result }, sender)
          })
          return { id: nextId++ }
        }
        if (failTab) throw new Error('Navigation rejected')
        const tab = { id: nextId++, ...properties }
        createdTabs.push(tab)
        tabWindows.set(tab.id, properties.windowId)
        return tab
      },
      remove: async () => {},
      update: async (id, properties) => {
        if (properties.url) events.push(`navigate:${properties.url}`)
        updatedTabs.push({ id, ...properties })
      },
      group: async (properties) => {
        groups.push(properties)
        const destination = properties.createProperties?.windowId ?? currentWindowId
        for (const id of properties.tabIds) tabWindows.set(id, destination)
        return 42
      },
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      get: async () => ({ title: 'Work', color: 'blue', collapsed: false }),
      update: async (_id, properties) => { groups.push(properties) },
    },
  }
  const sandbox = { exports: {}, chrome, crypto: webcrypto, URL, TextEncoder, setTimeout, clearTimeout, Error, Date }
  vm.runInNewContext(compiled, sandbox)
  return {
    ...sandbox.exports, nativeCalls, createdWindows, createAttempts, createdTabs, updatedTabs, updatedWindows, groups, events, tabWindows,
    snapshot: () => saved,
    setSnapshot: (value) => { saved = value },
    setWindows: (value) => { windows = value },
    failTabs: () => { failTab = true },
    failCreate: (failure) => { createError = failure },
    failName: (failure) => { nameError = failure },
  }
}

const normal = {
  id: 1, incognito: false, state: 'normal', left: 10, top: 20, width: 900, height: 700,
  tabs: [
    { id: 11, url: 'https://example.com/', pinned: true, active: true, groupId: -1 },
    { id: 12, url: 'https://example.org/', pinned: false, active: false, groupId: 7 },
  ],
}
const incognito = {
  id: 2, incognito: true, state: 'normal',
  tabs: [{ id: 21, url: 'https://private.example/', pinned: false, active: true, groupId: -1 }],
}

test('saves and restores normal windows, names, tabs and groups without incognito data', async () => {
  const h = harness([normal, incognito])
  const saved = await h.saveWindowSnapshot()
  assert.equal(saved.windows, 1)
  assert.equal(saved.tabs, 2)
  const snapshot = h.snapshot()
  assert.equal(snapshot.windows[0].name, 'Window 1')
  assert.equal(snapshot.windows[0].groups[0].title, 'Work')
  assert.equal(JSON.stringify(snapshot).includes('private.example'), false)

  const restored = await h.restoreWindowSnapshot()
  assert.equal(restored.windows, 1)
  assert.equal(restored.tabs, 2)
  assert.equal(restored.repositioned, 0)
  assert.equal(h.createdWindows[0].url, 'about:blank')
  assert.equal(h.updatedTabs.some((tab) => tab.url === 'https://example.com/'), true)
  assert.equal(h.createdTabs[0].url, 'https://example.org/')
  assert.equal(h.updatedTabs.some((tab) => tab.pinned), true)
  assert.equal(h.groups[1].title, 'Work')
})

test('restores tab groups in their own windows rather than the focused window', async () => {
  const h = harness([normal, { ...normal, id: 2 }])
  await h.saveWindowSnapshot()
  await h.restoreWindowSnapshot()
  assert.equal(h.createdWindows.length, 2)
  assert.equal(h.createdTabs.length, 2)
  for (let i = 0; i < 2; i++) {
    const windowId = h.createdWindows[i].id
    const tabId = h.createdTabs[i].id
    assert.equal(h.groups[i * 2].createProperties.windowId, windowId)
    assert.equal(h.groups[i * 2].tabIds[0], tabId)
    assert.equal(h.tabWindows.get(tabId), windowId)
  }
})

test('names all blank windows before opening pages and continues after naming errors', async () => {
  const h = harness([normal, { ...normal, id: 2 }])
  await h.saveWindowSnapshot()
  h.failName((name) => name === 'Window 1' ? 'Menu blocked by a dialog' : null)
  const restored = await h.restoreWindowSnapshot()
  assert.equal(restored.windows, 2)
  assert.equal(restored.tabs, 4)
  assert.equal(restored.nameFailures.length, 1)
  assert.equal(restored.nameFailures[0].index, 1)
  assert.equal(restored.nameFailures[0].name, 'Window 1')
  assert.match(restored.nameFailures[0].error, /Menu blocked/)
  assert.deepEqual(h.events, ['name:Window 1', 'name:Window 2', 'navigate:https://example.com/', 'navigate:https://example.com/'])
  assert.equal(h.createdTabs.length, 2)
})

test('includes earlier naming errors if a later tab fails', async () => {
  const h = harness([normal])
  await h.saveWindowSnapshot()
  h.failName(() => 'Menu blocked')
  h.failTabs()
  await assert.rejects(h.restoreWindowSnapshot(), /naming failures: #1 "Window 1": Menu blocked.*Navigation rejected/)
})

test('restores a window using default bounds when its saved screen position is invalid', async () => {
  const h = harness([normal])
  await h.saveWindowSnapshot()
  h.failCreate((options) => options.left !== undefined
    ? 'Invalid value for bounds. Bounds must be at least 50% within visible screen space.'
    : null)
  const restored = await h.restoreWindowSnapshot()
  assert.equal(restored.repositioned, 1)
  assert.equal(restored.tabs, 2)
  assert.equal(h.createAttempts.length, 2)
  assert.equal(h.createAttempts[0].left, 10)
  assert.equal('left' in h.createAttempts[1], false)
  assert.equal('width' in h.createAttempts[1], false)
  assert.equal(h.createdWindows.length, 1)
  assert.equal(h.groups[1].title, 'Work')
})

test('does not retry unrelated window creation failures', async () => {
  const h = harness([normal])
  await h.saveWindowSnapshot()
  h.failCreate(() => 'Cannot open this URL')
  await assert.rejects(h.restoreWindowSnapshot(), /creating 0 window.*Cannot open this URL/)
  assert.equal(h.createAttempts.length, 1)
})

test('does not overwrite a snapshot when windows change during capture', async () => {
  const h = harness([normal])
  const old = { preserved: true }
  h.setSnapshot(old)
  const pending = h.saveWindowSnapshot()
  h.setWindows([{ ...normal, tabs: [normal.tabs[0]] }])
  await assert.rejects(pending, /changed while saving/)
  assert.equal(h.snapshot(), old)
  assert.equal(h.nativeCalls.includes('save'), false)
})

test('preserves minimized state and restores the original focused window', async () => {
  const focused = { ...normal, focused: true }
  const minimized = { ...normal, id: 3, focused: false, state: 'minimized', tabs: [{ ...normal.tabs[0], id: 31 }] }
  const h = harness([focused, minimized])
  await h.saveWindowSnapshot()
  assert.equal(h.snapshot().windows[1].state, 'minimized')
  assert.equal(h.updatedWindows.some((window) => window.id === 3 && window.state === 'minimized'), true)
  assert.equal(h.updatedWindows.at(-1).id, 1)
  assert.equal(h.updatedWindows.at(-1).focused, true)
})

test('rejects invalid snapshots before opening windows and reports partial restore failures', async () => {
  const h = harness([normal])
  h.setSnapshot({ version: 1, savedAt: '', windows: [{ tabs: [] }] })
  await assert.rejects(h.restoreWindowSnapshot(), /invalid/)
  assert.equal(h.createdWindows.length, 0)

  await h.saveWindowSnapshot()
  h.failTabs()
  await assert.rejects(h.restoreWindowSnapshot(), /after creating 1 window.*Navigation rejected/)
  assert.equal(h.createdWindows.length, 1)
})
