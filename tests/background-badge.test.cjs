const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/background.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const completionDate = {}
vm.runInNewContext(ts.transpileModule(
  fs.readFileSync(path.join(__dirname, '../src/completion-date.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText, { exports: completionDate })

function loadBackground({ get, query, setBadgeText, supabase }) {
  const listeners = {}
  const warnings = []
  const errors = []
  const notifications = []
  const notificationOutcomes = []
  const chrome = {
    contextMenus: { onClicked: { addListener: () => {} } },
    tabs: {
      get,
      query,
      onActivated: { addListener: (handler) => { listeners.activated = handler } },
      onUpdated: { addListener: (handler) => { listeners.updated = handler } },
      onRemoved: { addListener: (handler) => { listeners.removed = handler } },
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
      if (name === './operation-notification') return { notifyOperation: async (message, outcome) => { notifications.push(message); notificationOutcomes.push(outcome) } }
      if (name === './completion-date') return completionDate
      throw new Error(`Unexpected import: ${name}`)
    },
  })
  return { listeners, warnings, errors, notifications, notificationOutcomes }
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

test('shows DONE when opening a read page and restores NOTE when marked unread', async () => {
  let isRead = true
  let notesQueries = 0
  const texts = []
  const tab = { id: 123, url: 'https://example.com' }
  const supabase = {
    from(table) {
      if (table === 'pages') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 1, is_read: isRead }, error: null }) }) }) }
      }
      assert.equal(table, 'page_notes')
      notesQueries++
      return { select: () => ({ eq: async () => ({ count: 1, error: null }) }) }
    },
  }
  const { listeners, errors } = loadBackground({
    get: async () => tab,
    query: async () => [tab],
    setBadgeText: async ({ text }) => { texts.push(text) },
    supabase,
  })

  listeners.activated({ tabId: 123 })
  await settle()
  assert.equal(texts.at(-1), 'DONE')
  assert.equal(notesQueries, 0)

  isRead = false
  listeners.message({ type: 'refresh-badge' })
  await settle()
  assert.equal(texts.at(-1), 'NOTE')
  assert.equal(notesQueries, 1)

  isRead = true
  listeners.updated(123, { url: tab.url }, tab)
  await settle()
  assert.equal(texts.at(-1), 'DONE')
  assert.equal(errors.length, 0)
})

test('does not let an older page lookup overwrite a newer badge', async () => {
  let finishOldLookup
  let lookups = 0
  const texts = []
  const supabase = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => ++lookups === 1
            ? new Promise((resolve) => { finishOldLookup = resolve })
            : Promise.resolve({ data: { id: 1, is_read: true }, error: null }),
        }),
      }),
    }),
  }
  const { listeners } = loadBackground({
    setBadgeText: async ({ text }) => { texts.push(text) },
    supabase,
  })
  const tab = { url: 'https://example.com' }
  listeners.updated(123, { url: tab.url }, tab)
  listeners.updated(123, { url: tab.url }, tab)
  await settle()
  finishOldLookup({ data: null, error: null })
  await settle()
  assert.deepEqual(texts, ['DONE'])
})

test('clears the badge for an unread page without notes and reports database errors', async () => {
  let pageError = null
  const texts = []
  const supabase = {
    from(table) {
      if (table === 'pages') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 1, is_read: false }, error: pageError }) }) }) }
      }
      return { select: () => ({ eq: async () => ({ count: 0, error: null }) }) }
    },
  }
  const { listeners, errors } = loadBackground({
    setBadgeText: async ({ text }) => { texts.push(text) },
    supabase,
  })
  const tab = { url: 'https://example.com' }
  listeners.updated(123, { url: tab.url }, tab)
  await settle()
  assert.deepEqual(texts, [''])
  pageError = { message: 'Database failed' }
  listeners.updated(123, { url: tab.url }, tab)
  await settle()
  assert.equal(errors.length, 1)
  assert.equal(errors[0][1], pageError)
  assert.deepEqual(texts, [''])
})

test('notifies when a completed page loads, including its saved date or an unknown-date message', async () => {
  const date = '2025-01-02'
  let page = { id: 1, is_read: true, completed_at: date }
  const tab = { id: 123, url: 'https://example.com' }
  const supabase = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: page, error: null }) }) }) }),
  }
  const { listeners, notifications, notificationOutcomes, errors } = loadBackground({
    get: async () => tab,
    setBadgeText: async () => {},
    supabase,
  })

  listeners.updated(123, { status: 'complete' }, tab)
  await settle()
  assert.equal(notifications[0], `Completed: ${new Date(`${date}T00:00:00`).toLocaleDateString()}. ${tab.url}`)
  assert.equal(notificationOutcomes[0], 'success')

  page = { id: 1, is_read: true, completed_at: null }
  listeners.updated(123, { status: 'complete' }, tab)
  await settle()
  assert.equal(notifications[1], `Completion date unavailable. ${tab.url}`)
  assert.equal(errors.length, 0)
})

test('does not notify for an unread page or after navigation interrupts the lookup', async () => {
  let page = { id: 1, is_read: false, completed_at: null }
  let finishNotificationLookup
  let delayNotification = false
  const tab = { id: 123, url: 'https://example.com' }
  const supabase = {
    from(table) {
      if (table === 'page_notes') return { select: () => ({ eq: async () => ({ count: 0, error: null }) }) }
      return {
        select: (columns) => ({
          eq: () => ({
            maybeSingle: () => delayNotification && columns === 'is_read, completed_at'
              ? new Promise((resolve) => { finishNotificationLookup = resolve })
              : Promise.resolve({ data: page, error: null }),
          }),
        }),
      }
    },
  }
  const { listeners, notifications } = loadBackground({
    get: async () => tab,
    setBadgeText: async () => {},
    supabase,
  })
  listeners.updated(123, { status: 'complete' }, tab)
  await settle()
  assert.equal(notifications.length, 0)

  page = { id: 1, is_read: true, completed_at: '2025-01-02' }
  delayNotification = true
  listeners.updated(123, { status: 'complete' }, tab)
  listeners.updated(123, { status: 'loading' }, tab)
  finishNotificationLookup({ data: page, error: null })
  await settle()
  assert.equal(notifications.length, 0)
})
