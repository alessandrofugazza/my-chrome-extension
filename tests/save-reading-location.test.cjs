const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/background.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText

test('saving again replaces only the same user and page', async () => {
  const rows = new Map()
  let userId = 'user-1'
  let quote = ''
  let click
  let notify
  let capturedFrameId
  let rejectNotification = false
  let notificationsSent = 0
  const errors = []
  const supabase = {
    auth: { getUser: async () => ({ data: { user: { id: userId } }, error: null }) },
    from: (table) => {
      assert.equal(table, 'reading_locations')
      return {
        upsert: async (row, options) => {
          assert.equal(options.onConflict, 'user_id,url')
          rows.set(`${row.user_id}|${row.url}`, row)
          return { error: null }
        },
      }
    },
  }
  const chrome = {
    contextMenus: { onClicked: { addListener: (handler) => { click = handler } } },
    notifications: { create: async (notification) => {
      notificationsSent++
      notify(notification)
      if (rejectNotification) throw new Error('Notifications unavailable')
    } },
    tabs: {
      get: async () => ({ url: 'https://example.com/page' }),
      onActivated: { addListener: () => {} },
      onUpdated: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
    },
    runtime: { onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} } },
  }
  const sandbox = {
    exports: {},
    chrome,
    console: { error: (...args) => { errors.push(args) } },
    Error,
    require: (name) => {
      if (name === './supabase') return { supabase }
      if (name === './operation-notification') return notificationModule
      if (name === './completion-date') return {}
      if (name === './send-reading-message') {
        return { sendReadingMessage: async (_tabId, _url, _message, frameId) => {
          capturedFrameId = frameId
          return { location: { quote, prefix: '', suffix: '' }, frameUrl: frameId ? 'https://frame.example/' : 'https://example.com/page' }
        } }
      }
      throw new Error(`Unexpected import: ${name}`)
    },
  }
  const notificationModule = {}
  const notificationSource = fs.readFileSync(path.join(__dirname, '../src/operation-notification.ts'), 'utf8')
  vm.runInNewContext(
    ts.transpileModule(notificationSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText,
    { exports: notificationModule, chrome, console: sandbox.console },
  )
  vm.runInNewContext(compiled, sandbox)

  async function save(text, frameId = 0) {
    quote = text
    const finished = new Promise((resolve) => { notify = resolve })
    click({ menuItemId: 'save-reading-location', frameId }, { id: 1, url: 'https://example.com/page' })
    const notification = await finished
    assert.match(notification.message, /saved or replaced/i)
    assert.equal(notification.iconUrl, 'icons/success.png')
    assert.equal(notification.title, 'Reading location')
  }

  await save('first')
  assert.equal(rows.get('user-1|https://example.com/page').frame_url, null)
  await save('second', 42)
  assert.equal(capturedFrameId, 42)
  assert.equal(rows.get('user-1|https://example.com/page').frame_url, 'https://frame.example/')
  quote = 'should not be saved'
  const failed = new Promise((resolve) => { notify = resolve })
  click({ menuItemId: 'save-reading-location', frameId: 42, frameUrl: 'https://changed.example/' }, { id: 1, url: 'https://example.com/page' })
  const failedNotification = await failed
  assert.match(failedNotification.message, /frame changed/)
  assert.equal(failedNotification.iconUrl, 'icons/failure.png')
  assert.equal(rows.get('user-1|https://example.com/page').quote, 'second')
  assert.equal(errors.length, 1)
  await save('main page')
  assert.equal(rows.get('user-1|https://example.com/page').frame_url, null)
  userId = 'user-2'
  await save('other user')

  assert.equal(rows.size, 2)
  assert.equal(rows.get('user-1|https://example.com/page').quote, 'main page')
  assert.equal(rows.get('user-2|https://example.com/page').quote, 'other user')

  rejectNotification = true
  const previousCount = notificationsSent
  await save('saved despite notification failure')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(rows.get('user-2|https://example.com/page').quote, 'saved despite notification failure')
  assert.equal(notificationsSent, previousCount + 1)
  assert.match(errors.at(-1)[0], /Failed to show operation notification/)
})
