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
    notifications: { create: async (notification) => { notify(notification) } },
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
    console,
    Error,
    require: (name) => {
      if (name === './supabase') return { supabase }
      if (name === './operation-notification') return { notifyOperation: async () => {} }
      if (name === './completion-date') return {}
      if (name === './send-reading-message') {
        return { sendReadingMessage: async () => ({ location: { quote, prefix: '', suffix: '' } }) }
      }
      throw new Error(`Unexpected import: ${name}`)
    },
  }
  vm.runInNewContext(compiled, sandbox)

  async function save(text) {
    quote = text
    const finished = new Promise((resolve) => { notify = resolve })
    click({ menuItemId: 'save-reading-location', frameId: 0 }, { id: 1, url: 'https://example.com/page' })
    const notification = await finished
    assert.match(notification.message, /saved or replaced/i)
  }

  await save('first')
  await save('second')
  userId = 'user-2'
  await save('other user')

  assert.equal(rows.size, 2)
  assert.equal(rows.get('user-1|https://example.com/page').quote, 'second')
  assert.equal(rows.get('user-2|https://example.com/page').quote, 'other user')
})
