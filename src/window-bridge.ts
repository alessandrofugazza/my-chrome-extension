import { NATIVE_HOST, WindowNameRequest } from './window-snapshot'

async function run() {
  const token = new URLSearchParams(location.search).get('token')
  if (!token) throw new Error('Missing window bridge token.')
  const ready: { request?: WindowNameRequest } = await chrome.runtime.sendMessage({ type: 'window-bridge-ready', token })
  if (!ready?.request) throw new Error('The window snapshot operation is no longer available.')

  let result: unknown
  try {
    result = await chrome.runtime.sendNativeMessage(NATIVE_HOST, ready.request)
  } catch (error) {
    result = { error: error instanceof Error ? error.message : String(error) }
  }
  await chrome.runtime.sendMessage({ type: 'window-bridge-complete', token, result })
}

void run().catch((error) => {
  document.body.textContent = `Window bridge failed: ${error instanceof Error ? error.message : String(error)}`
})
