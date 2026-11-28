import type { ReadingLocation } from './reading-location'

type ReadingMessage =
  | { type: 'capture-reading-location' }
  | { type: 'find-reading-location'; location: ReadingLocation; frameUrl?: string }
  | { type: 'go-to-reading-location'; location: ReadingLocation; frameUrl?: string }

type ReadingResponse = {
  location?: ReadingLocation
  ok?: boolean
  found?: boolean
  frameUrl?: string
  error?: string
}

export async function sendReadingMessage(
  tabId: number,
  url: string,
  message: ReadingMessage,
  frameId = 0,
): Promise<ReadingResponse> {
  try {
    return await chrome.tabs.sendMessage(tabId, message, { frameId })
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('Receiving end does not exist')) throw error
  }

  const tab = await chrome.tabs.get(tabId)
  if (tab.url !== url) throw new Error('The tab has navigated to a different page. Try again on the current page.')

  try {
    await chrome.scripting.insertCSS({
      target: { tabId, frameIds: [frameId] },
      files: ['reading-highlight.css'],
    })
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      files: ['reading-content.js'],
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not access this page or frame. Reload the page; Chrome may restrict extensions here: ${detail}`)
  }

  const currentTab = await chrome.tabs.get(tabId)
  if (currentTab.url !== url) throw new Error('The tab has navigated to a different page. Try again on the current page.')
  return chrome.tabs.sendMessage(tabId, message, { frameId })
}

export async function goToReadingMessage(
  tabId: number,
  url: string,
  location: ReadingLocation,
  frameUrl: string | null,
): Promise<ReadingResponse> {
  if (frameUrl === null) {
    return sendReadingMessage(tabId, url, { type: 'go-to-reading-location', location })
  }

  const frames = await chrome.webNavigation.getAllFrames({ tabId })
  if (!frames) throw new Error('Could not inspect the page frames. Reload the page and try again.')
  const subframes = frames.filter((frame) => frame.frameId !== 0)
  const exact = subframes.filter((frame) => frame.url === frameUrl)
  const savedUrl = new URL(frameUrl)
  const savedOrigin = savedUrl.origin
  const candidates = exact.length ? exact : subframes.filter((frame) => {
    const candidateUrl = new URL(frame.url)
    return savedOrigin === 'null' || candidateUrl.origin === savedOrigin || candidateUrl.origin === 'null'
  })
  if (!candidates.length) throw new Error('The saved embedded frame could not be found. The page may have changed.')

  const matches: { frameId: number; frameUrl: string }[] = []
  for (const frame of candidates) {
    const response = await sendReadingMessage(tabId, url, {
      type: 'find-reading-location',
      location,
      ...(exact.length ? { frameUrl } : {}),
    }, frame.frameId)
    if (response?.error) throw new Error(response.error)
    if (typeof response?.found !== 'boolean') throw new Error('Could not search the embedded frame.')
    if (response.found) {
      if (!response.frameUrl) throw new Error('Could not identify the embedded frame. Reload the page and try again.')
      const currentUrl = new URL(response.frameUrl)
      if (!exact.length && (savedOrigin === 'null'
        ? currentUrl.protocol !== savedUrl.protocol
        : currentUrl.origin !== savedOrigin)) continue
      matches.push({ frameId: frame.frameId, frameUrl: response.frameUrl })
    }
  }
  if (matches.length !== 1) {
    throw new Error(matches.length ? 'The saved text was found in multiple embedded frames.' : 'The saved text could not be found in the embedded frame.')
  }
  return sendReadingMessage(tabId, url, {
    type: 'go-to-reading-location',
    location,
    frameUrl: matches[0].frameUrl,
  }, matches[0].frameId)
}
