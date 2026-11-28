const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/operation-notification.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText

test('creates a Chrome notification and logs delivery errors', async () => {
  const notifications = []
  const errors = []
  let reject = false
  const sandbox = {
    exports: {},
    chrome: { notifications: { create: async (notification) => {
      notifications.push(notification)
      if (reject) throw new Error('Notifications unavailable')
    } } },
    console: { error: (...args) => errors.push(args) },
  }
  vm.runInNewContext(compiled, sandbox)
  await sandbox.exports.notifyOperation('Note added.', 'success')
  assert.equal(notifications[0].message, 'Note added.')
  assert.equal(notifications[0].title, 'Page notes')
  assert.equal(notifications[0].iconUrl, 'icons/success.png')
  await sandbox.exports.notifyOperation('Could not save.', 'failure', 'Reading location')
  assert.equal(notifications[1].message, 'Could not save.')
  assert.equal(notifications[1].title, 'Reading location')
  assert.equal(notifications[1].iconUrl, 'icons/failure.png')
  for (const notification of notifications) {
    assert.ok(fs.existsSync(path.join(__dirname, '../public', notification.iconUrl)))
  }
  reject = true
  await sandbox.exports.notifyOperation('Could not delete note.', 'failure')
  assert.match(errors[0][0], /Failed to show operation notification/)
})
