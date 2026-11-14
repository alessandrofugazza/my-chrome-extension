import type { ReadingLocation } from './reading-location'

type ReadingMessage =
  | { type: 'capture-reading-location' }
  | { type: 'go-to-reading-location'; location: ReadingLocation }

type ReadingResponse = {
  location?: ReadingLocation
  ok?: boolean
  error?: string
}

export async function sendReadingMessage(
  tabId: number,
  url: string,
  message: ReadingMessage,
): Promise<ReadingResponse> {
  try {
    return await chrome.tabs.sendMessage(tabId, message, { frameId: 0 })
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('Receiving end does not exist')) throw error
  }

  const tab = await chrome.tabs.get(tabId)
  if (tab.url !== url) throw new Error('The tab has navigated to a different page. Try again on the current page.')

  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: ['reading-content.js'],
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not access this page. Chrome may restrict extensions here: ${detail}`)
  }

  const currentTab = await chrome.tabs.get(tabId)
  if (currentTab.url !== url) throw new Error('The tab has navigated to a different page. Try again on the current page.')
  return chrome.tabs.sendMessage(tabId, message, { frameId: 0 })
}
