const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/options/App.tsx'), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText

function createOptions() {
  const state = [
    { user: { email: 'user@example.com' } }, '', '', '', false,
    [{ id: 1, url: 'https://example.com', notes: [{ id: 2, note: 'Note', created_at: '2025-01-01' }] }],
  ]
  let index = 0
  let failure = null
  const messages = []
  const outcomes = []
  const react = {
    useState(initial) {
      const current = index++
      if (!(current in state)) state[current] = initial
      return [state[current], (next) => {
        state[current] = typeof next === 'function' ? next(state[current]) : next
      }]
    },
    useCallback: (fn) => fn,
    useEffect: () => {},
  }
  const supabase = {
    from(table) {
      const result = () => failure === table
        ? { data: null, error: { message: 'Database failed' } }
        : { data: [{ id: 2 }], error: null }
      const query = {
        delete: () => query,
        eq: () => query,
        select: () => query,
        single: async () => result(),
        then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
      }
      return query
    },
  }
  const jsx = (type, props) => ({ type, props: props || {} })
  const sandbox = {
    exports: {}, Error, console, window: { confirm: () => true },
    require(name) {
      if (name === 'react') return { __esModule: true, default: react, ...react }
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' }
      if (name === '@mui/material') return new Proxy({}, { get: (_, key) => key })
      if (name.startsWith('@mui/icons-material/')) return { __esModule: true, default: name }
      if (name === '../supabase') return { supabase }
      if (name === '../auth') return {}
      if (name === '../operation-notification') return { notifyOperation: (message, outcome) => { messages.push(message); outcomes.push(outcome) } }
      if (name === './WindowSnapshots') return { __esModule: true, default: 'WindowSnapshots' }
      throw new Error(`Unexpected import: ${name}`)
    },
  }
  vm.runInNewContext(compiled, sandbox)
  function find(title) {
    index = 0
    const visit = (node) => {
      if (!node || typeof node !== 'object' || !node.props) return null
      if (node.type === 'Tooltip' && node.props.title === title) return node.props.children
      for (const value of Object.values(node.props)) {
        for (const child of Array.isArray(value) ? value : [value]) {
          const found = visit(child)
          if (found) return found
        }
      }
      return null
    }
    const found = visit(sandbox.exports.default())
    assert.ok(found, `Missing ${title}`)
    return found
  }
  return { find, messages, outcomes, fail: (table) => { failure = table }, notes: () => state[5] }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

test('options reports individual deletion success and failure', async () => {
  const options = createOptions()
  options.fail('page_notes')
  options.find('Delete note').props.onClick()
  await flush()
  assert.match(options.messages.at(-1), /Could not delete note: Database failed/)
  assert.equal(options.outcomes.at(-1), 'failure')
  assert.equal(options.notes().length, 1)
  options.fail(null)
  options.find('Delete note').props.onClick()
  await flush()
  assert.equal(options.messages.at(-1), 'Note deleted.')
  assert.equal(options.outcomes.at(-1), 'success')
  assert.equal(options.notes().length, 0)
})

test('options reports bulk deletion and a partial page cleanup failure accurately', async () => {
  const options = createOptions()
  const click = () => options.find('Delete all notes for this page').props.onClick({ stopPropagation() {} })
  options.fail('page_notes')
  click()
  await flush()
  assert.match(options.messages.at(-1), /Could not delete notes: Database failed/)
  assert.equal(options.notes().length, 1)
  options.fail('pages')
  click()
  await flush()
  assert.match(options.messages.at(-1), /Notes deleted, but could not delete the page: Database failed/)
  assert.equal(options.outcomes.at(-1), 'failure')
  assert.equal(options.notes().length, 0)

  const successful = createOptions()
  successful.find('Delete all notes for this page').props.onClick({ stopPropagation() {} })
  await flush()
  assert.equal(successful.messages.at(-1), 'All notes for the page deleted.')
})
