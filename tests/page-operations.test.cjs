const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/popup/App.tsx'), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText
const completionDate = {}
vm.runInNewContext(ts.transpileModule(
  fs.readFileSync(path.join(__dirname, '../src/completion-date.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText, { exports: completionDate })

function createPopup({ missingPage = false, initialRead = false, initialCompletedAt = null, initialLocation = null } = {}) {
  const state = []
  let stateIndex = 0
  let firstRender = true
  const effects = []
  const messages = []
  const outcomes = []
  const badgeMessages = []
  let failure = null
  let rows = [{ id: 1, note: 'Original', created_at: '2025-01-01' }]
  let readingLocation = initialLocation
  let read = initialRead
  let completedAt = initialCompletedAt
  const user = { id: 'user-1' }

  function result(table, action, values) {
    if (failure === `${table}:${action}`) return { data: null, error: { message: 'Database failed' } }
    if (table === 'reading_locations') {
      if (action === 'select') return { data: readingLocation, error: null }
      if (action === 'delete') {
        if (!readingLocation || readingLocation.id !== values.id) return { data: null, error: { message: 'No matching reading location' } }
        readingLocation = null
        return { data: { id: values.id }, error: null }
      }
    }
    if (table === 'pages') {
      if (action === 'select') return { data: missingPage ? null : { id: 10, is_read: read, completed_at: completedAt }, error: null }
      if (action === 'upsert') return { data: { id: 10 }, error: null }
      if (action === 'update') {
        read = values.is_read
        completedAt = values.completed_at
        return { data: { id: 10, completed_at: completedAt }, error: null }
      }
    }
    if (action === 'select') return { data: rows.slice(), error: null }
    if (action === 'insert') {
      const row = { id: 2, note: values.note, created_at: '2025-01-02' }
      rows.push(row)
      return { data: row, error: null }
    }
    if (action === 'update') {
      rows = rows.map((row) => row.id === values.id ? { ...row, note: values.note } : row)
      return { data: rows.find((row) => row.id === values.id), error: null }
    }
    if (action === 'delete') {
      rows = rows.filter((row) => row.id !== values.id)
      return { data: { id: values.id }, error: null }
    }
    throw new Error(`Unexpected operation: ${table}:${action}`)
  }

  const supabase = {
    auth: { getUser: async () => ({ data: { user }, error: null }) },
    from(table) {
      let action = 'select'
      let values = {}
      const query = {
        select() { return query },
        eq(key, value) { if (key === 'id') values.id = value; return query },
        order() { return query },
        insert(row) { action = 'insert'; values = row; return query },
        update(row) { action = 'update'; values = row; return query },
        upsert(row) { action = 'upsert'; values = row; return query },
        delete() { action = 'delete'; return query },
        single: async () => result(table, action, values),
        maybeSingle: async () => result(table, action, values),
        then(resolve, reject) { return Promise.resolve(result(table, action, values)).then(resolve, reject) },
      }
      return query
    },
  }
  const react = {
    useState(initial) {
      const index = stateIndex++
      if (firstRender) state[index] = initial
      return [state[index], (next) => {
        state[index] = typeof next === 'function' ? next(state[index]) : next
      }]
    },
    useCallback: (fn) => fn,
    useEffect: (fn) => { if (firstRender) effects.push(fn) },
  }
  const jsx = (type, props) => ({ type, props: props || {} })
  const sandbox = {
    exports: {}, Error, console,
    chrome: {
      tabs: { query: async () => [{ id: 1, url: 'https://example.com' }] },
      runtime: { sendMessage: async (message) => { badgeMessages.push(message.type) } },
    },
    require(name) {
      if (name === 'react') return react
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' }
      if (name === '@mui/material') return new Proxy({}, { get: (_, key) => key })
      if (name.startsWith('@mui/icons-material/')) return { __esModule: true, default: name }
      if (name === '../supabase') return { supabase }
      if (name === '../operation-notification') return { notifyOperation: (message, outcome) => { messages.push(message); outcomes.push(outcome) } }
      if (name === '../completion-date') return completionDate
      if (name === '../send-reading-message') return { goToReadingMessage: async () => ({ ok: true }) }
      throw new Error(`Unexpected import: ${name}`)
    },
  }
  vm.runInNewContext(compiled, sandbox)
  function render() {
    stateIndex = 0
    const tree = sandbox.exports.default()
    firstRender = false
    return tree
  }
  function find(predicate) {
    const visit = (node) => {
      if (!node || typeof node !== 'object' || !node.props) return null
      if (predicate(node)) return node
      for (const value of Object.values(node.props || {})) {
        for (const child of Array.isArray(value) ? value : [value]) {
          const found = visit(child)
          if (found) return found
        }
      }
      return null
    }
    const found = visit(render())
    assert.ok(found, 'Expected UI control was not found')
    return found
  }
  render()
  effects.forEach((effect) => effect())
  return {
    find, messages, outcomes, badgeMessages,
    fail: (operation) => { failure = operation },
    clearFailure: () => { failure = null },
    rows: () => rows,
    read: () => read,
    completedAt: () => completedAt,
    readingLocation: () => readingLocation,
    removeLocationFromDatabase: () => { readingLocation = null },
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))
const label = (name) => (node) => node.props.label === name
const aria = (name) => (node) => node.props['aria-label'] === name
const submit = { preventDefault() {} }

test('adding, editing, deleting, and toggling read report actual outcomes', async () => {
  const popup = createPopup()
  await flush()

  popup.find(label('New note')).props.onChange({ target: { value: 'Added' } })
  popup.fail('page_notes:insert')
  await popup.find((node) => node.type === 'Box' && node.props.onSubmit).props.onSubmit(submit)
  assert.match(popup.messages.at(-1), /Could not add note: Database failed/)
  assert.equal(popup.outcomes.at(-1), 'failure')
  assert.equal(popup.rows().length, 1)
  popup.clearFailure()
  await popup.find((node) => node.type === 'Box' && node.props.onSubmit).props.onSubmit(submit)
  assert.equal(popup.messages.at(-1), 'Note added.')
  assert.equal(popup.outcomes.at(-1), 'success')
  assert.equal(popup.rows().length, 2)

  popup.find(aria('Edit note')).props.onClick()
  popup.find(label('Edit note')).props.onChange({ target: { value: 'Changed' } })
  popup.fail('page_notes:update')
  await popup.find((node) => node.type === 'Box' && node.props.onSubmit && node.props.sx?.width === '100%').props.onSubmit(submit)
  assert.match(popup.messages.at(-1), /Could not update note: Database failed/)
  assert.equal(popup.rows()[1].note, 'Added')
  popup.clearFailure()
  await popup.find((node) => node.type === 'Box' && node.props.onSubmit && node.props.sx?.width === '100%').props.onSubmit(submit)
  assert.equal(popup.messages.at(-1), 'Note updated.')
  assert.equal(popup.rows()[1].note, 'Changed')

  popup.fail('pages:update')
  const badgeMessagesBeforeToggle = popup.badgeMessages.length
  popup.find((node) => node.type === 'Checkbox').props.onChange()
  await flush()
  assert.match(popup.messages.at(-1), /Could not mark page as read: Database failed/)
  assert.equal(popup.outcomes.at(-1), 'failure')
  assert.equal(popup.read(), false)
  assert.equal(popup.completedAt(), null)
  assert.equal(popup.badgeMessages.length, badgeMessagesBeforeToggle)
  popup.clearFailure()
  popup.find((node) => node.type === 'Checkbox').props.onChange()
  await flush()
  assert.match(popup.completedAt(), /^\d{4}-\d{2}-\d{2}$/)
  const displayDate = new Date(`${popup.completedAt()}T00:00:00`).toLocaleDateString()
  assert.equal(popup.messages.at(-1), `Page marked as read on ${displayDate}.`)
  assert.equal(popup.outcomes.at(-1), 'success')
  assert.equal(
    popup.find((node) => node.props.children === `Completed: ${displayDate}`).type,
    'Typography',
  )
  assert.equal(popup.badgeMessages.at(-1), 'refresh-badge')
  assert.equal(popup.badgeMessages.length, badgeMessagesBeforeToggle + 1)
  popup.fail('pages:update')
  popup.find((node) => node.type === 'Checkbox').props.onChange()
  await flush()
  assert.match(popup.messages.at(-1), /Could not mark page as unread/)
  assert.equal(popup.read(), true)
  assert.ok(popup.completedAt())
  popup.clearFailure()
  popup.find((node) => node.type === 'Checkbox').props.onChange()
  await flush()
  assert.equal(popup.messages.at(-1), 'Page marked as unread.')
  assert.equal(popup.completedAt(), null)
  assert.equal(popup.badgeMessages.length, badgeMessagesBeforeToggle + 2)

  popup.fail('page_notes:delete')
  popup.find(aria('Delete note')).props.onClick()
  await flush()
  assert.match(popup.messages.at(-1), /Could not delete note: Database failed/)
  assert.equal(popup.rows().length, 2)
  popup.clearFailure()
  popup.find(aria('Delete note')).props.onClick()
  await flush()
  assert.equal(popup.messages.at(-1), 'Note deleted.')
  assert.equal(popup.rows().length, 1)
})

test('page creation failures notify the user and retain the note draft', async () => {
  const popup = createPopup({ missingPage: true })
  await flush()
  popup.fail('pages:upsert')
  popup.find(label('New note')).props.onChange({ target: { value: 'Draft' } })
  await popup.find((node) => node.type === 'Box' && node.props.onSubmit).props.onSubmit(submit)
  assert.match(popup.messages.at(-1), /Could not add note: Database failed/)
  assert.equal(popup.find(label('New note')).props.value, 'Draft')
  popup.find((node) => node.type === 'Checkbox').props.onChange()
  await flush()
  assert.match(popup.messages.at(-1), /Could not mark page as read: Database failed/)
})

test('shows saved completion dates and identifies older pages with unknown dates', async () => {
  const date = '2025-01-02'
  const popup = createPopup({ initialRead: true, initialCompletedAt: date })
  await flush()
  assert.equal(
    popup.find((node) => node.props.children === `Completed: ${new Date(`${date}T00:00:00`).toLocaleDateString()}`).type,
    'Typography',
  )

  const legacyPopup = createPopup({ initialRead: true })
  await flush()
  assert.equal(legacyPopup.find((node) => node.props.children === 'Completion date unavailable.').type, 'Typography')
})

test('deletes a reading location only after the database confirms it', async () => {
  const location = { id: 'location-1', quote: 'Saved text', prefix: '', suffix: '', frame_url: null }
  const popup = createPopup({ initialLocation: location })
  await flush()

  popup.fail('reading_locations:delete')
  popup.find(aria('Delete reading location')).props.onClick()
  await flush()
  assert.equal(popup.readingLocation(), location)
  assert.equal(popup.outcomes.at(-1), 'failure')
  assert.match(popup.messages.at(-1), /Could not delete reading location: Database failed/)
  popup.find(aria('Delete reading location'))

  popup.clearFailure()
  popup.find(aria('Delete reading location')).props.onClick()
  await flush()
  assert.equal(popup.readingLocation(), null)
  assert.equal(popup.outcomes.at(-1), 'success')
  assert.equal(popup.messages.at(-1), 'Reading location deleted.')
  popup.find((node) => node.props.children === 'Select text on the page and right-click to save a location.')
})

test('reports when a reading location is no longer available to delete', async () => {
  const popup = createPopup({
    initialLocation: { id: 'location-1', quote: 'Saved text', prefix: '', suffix: '', frame_url: null },
  })
  await flush()
  popup.removeLocationFromDatabase()
  popup.find(aria('Delete reading location')).props.onClick()
  await flush()
  assert.equal(popup.outcomes.at(-1), 'failure')
  assert.match(popup.messages.at(-1), /No matching reading location/)
  popup.find(aria('Delete reading location'))
})
