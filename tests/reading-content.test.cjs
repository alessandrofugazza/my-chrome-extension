const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

function compile(name) {
  const source = fs.readFileSync(path.join(__dirname, '../src', name), 'utf8')
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
}

const readingLocation = {}
vm.runInNewContext(compile('reading-location.ts'), { exports: readingLocation })
const compiled = compile('reading-content.ts')

function loadContent(supported = true) {
  const element = {
    parentElement: null,
    scrollHeight: 0,
    clientHeight: 0,
    scrollIntoView() {},
  }
  const text = { data: 'First passage and second passage', length: 32, parentElement: element }
  const highlights = new Map()
  let selectedRange
  let listener
  const sandbox = {
    exports: {},
    chrome: { runtime: { onMessage: { addListener: (handler) => { listener = handler } } } },
    document: {
      body: {},
      createTreeWalker: () => {
        let visited = false
        return { nextNode: () => { if (visited) return null; visited = true; return text } }
      },
      createRange: () => ({
        setStart(node, offset) { this.start = { node, offset } },
        setEnd(node, offset) { this.end = { node, offset } },
        getBoundingClientRect: () => ({ top: 0 }),
      }),
    },
    window: {
      location: { href: 'https://example.com/' },
      innerHeight: 800,
      scrollBy() {},
      getSelection: () => ({
        removeAllRanges: () => { selectedRange = undefined },
        addRange: (range) => { selectedRange = range },
      }),
    },
    NodeFilter: { SHOW_TEXT: 4 },
    CSS: supported ? { highlights } : {},
    Error,
    require: (name) => {
      if (name === './reading-location') return readingLocation
      throw new Error(`Unexpected import: ${name}`)
    },
  }
  if (supported) sandbox.Highlight = class {
    constructor(range) { this.range = range }
  }
  vm.runInNewContext(compiled, sandbox)
  function go(quote) {
    let response
    listener({ type: 'go-to-reading-location', location: { quote, prefix: '', suffix: '' } }, {}, (value) => { response = value })
    return response
  }
  return {
    go, highlights, text,
    selection: () => selectedRange,
    clearSelection: () => { selectedRange = undefined },
  }
}

test('keeps highlighting after selection is cleared and replaces it on the next jump', () => {
  const { go, highlights, text, selection, clearSelection } = loadContent()
  assert.equal(go('First passage').ok, true)
  const first = highlights.get('my-extension-reading-location')
  assert.equal(first.range.start.node, text)
  assert.equal(first.range.start.offset, 0)
  assert.equal(first.range.end.offset, 13)
  assert.equal(selection(), first.range)
  clearSelection()
  assert.equal(selection(), undefined)
  assert.equal(highlights.get('my-extension-reading-location'), first)

  assert.equal(go('second passage').ok, true)
  const second = highlights.get('my-extension-reading-location')
  assert.notEqual(second, first)
  assert.equal(second.range.start.offset, 18)
  assert.equal(second.range.end.offset, 32)
})

test('reports when persistent highlighting is unsupported', () => {
  const { go } = loadContent(false)
  assert.match(go('First passage').error, /does not support persistent text highlights/)
})
