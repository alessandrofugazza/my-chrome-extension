import { findReadingLocation, ReadingLocation } from './reading-location'

function getDocumentText(): { text: string; nodes: Text[] } {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  let node: Node | null
  while ((node = walker.nextNode())) nodes.push(node as Text)
  return { text: nodes.map((item) => item.data).join(''), nodes }
}

function captureReadingLocation(): ReadingLocation {
  const selection = window.getSelection()
  if (!document.body || !selection || selection.rangeCount !== 1 || selection.isCollapsed) {
    throw new Error('Select text on the page before saving a reading location.')
  }
  const active = document.activeElement
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && active.isContentEditable)) {
    throw new Error('Select text on the page, not in an input or editable field.')
  }

  const range = selection.getRangeAt(0)
  if (!document.body.contains(range.commonAncestorContainer)) {
    throw new Error('Select text on the page, not in an input or editable field.')
  }

  const quote = range.toString()
  if (!quote.trim()) throw new Error('Select some text before saving a reading location.')

  const before = document.createRange()
  before.selectNodeContents(document.body)
  before.setEnd(range.startContainer, range.startOffset)
  const start = before.toString().length
  const { text } = getDocumentText()
  if (text.slice(start, start + quote.length) !== quote) {
    throw new Error('Could not capture this selection. Try selecting different text.')
  }

  return {
    quote,
    prefix: text.slice(Math.max(0, start - 80), start),
    suffix: text.slice(start + quote.length, start + quote.length + 80),
  }
}

function goToReadingLocation(location: ReadingLocation): void {
  if (!document.body) throw new Error('The page is not ready yet.')
  const { text, nodes } = getDocumentText()
  const start = findReadingLocation(text, location)
  if (start === null) {
    throw new Error('The saved text could not be found uniquely. The page may have changed.')
  }

  const end = start + location.quote.length
  let offset = 0
  let startNode: Text | undefined
  let endNode: Text | undefined
  let startOffset = 0
  let endOffset = 0
  for (const node of nodes) {
    const next = offset + node.length
    if (!startNode && start < next) {
      startNode = node
      startOffset = start - offset
    }
    if (startNode && end <= next) {
      endNode = node
      endOffset = end - offset
      break
    }
    offset = next
  }
  if (!startNode || !endNode) throw new Error('Could not locate the saved text on this page.')

  const range = document.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  if (typeof Highlight === 'undefined' || typeof CSS === 'undefined' || !CSS.highlights) {
    throw new Error('This browser does not support persistent text highlights.')
  }
  const selection = window.getSelection()
  if (!selection) throw new Error('Could not select the saved text on this page.')
  selection.removeAllRanges()
  selection.addRange(range)
  CSS.highlights.set('my-extension-reading-location', new Highlight(range))

  const element = startNode.parentElement
  if (!element) throw new Error('Could not scroll to the saved text.')
  element.scrollIntoView({ block: 'center', inline: 'nearest' })
  for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight && parent.clientHeight > 0) {
      const rect = range.getBoundingClientRect()
      const container = parent.getBoundingClientRect()
      parent.scrollTop += rect.top - container.top - parent.clientHeight / 2
    }
  }
  const rect = range.getBoundingClientRect()
  window.scrollBy({ top: rect.top - window.innerHeight / 2, behavior: 'smooth' })
}

declare global {
  interface Window {
    readingLocationListenerInstalled?: boolean
  }
}

if (!window.readingLocationListenerInstalled) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'capture-reading-location' && message?.type !== 'find-reading-location' && message?.type !== 'go-to-reading-location') return
    try {
      if (message.frameUrl !== undefined && message.frameUrl !== window.location.href) {
        throw new Error('The embedded frame changed before the reading location could be used.')
      }
      if (message.type === 'capture-reading-location') {
        sendResponse({ location: captureReadingLocation(), frameUrl: window.location.href })
      } else if (message.type === 'find-reading-location') {
        if (!document.body) throw new Error('The embedded frame is not ready yet.')
        const { text } = getDocumentText()
        const found = findReadingLocation(text, message.location) !== null
        if (!found && text.includes(message.location.quote)) {
          throw new Error('The saved text is ambiguous in an embedded frame.')
        }
        sendResponse({ found, frameUrl: window.location.href })
      } else {
        goToReadingLocation(message.location)
        sendResponse({ ok: true })
      }
    } catch (error) {
      sendResponse({ error: error instanceof Error ? error.message : 'Could not use the reading location.' })
    }
  })
  window.readingLocationListenerInstalled = true
}
