import { supabase } from './supabase'
import { sendReadingMessage } from './send-reading-message'
import { notifyOperation } from './operation-notification'
import { formatCompletionDate } from './completion-date'

const READING_LOCATION_MENU = 'save-reading-location'
const badgeRequests = new Map<number, object>()
const readNotifications = new Map<number, object>()

function startBadgeRequest(tabId: number) {
  const request = {}
  badgeRequests.set(tabId, request)
  return request
}

async function notifyReadingLocation(message: string) {
  await chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon.png',
    title: 'Reading location',
    message,
  })
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== READING_LOCATION_MENU) return

  void (async () => {
    try {
      if (tab?.id === undefined || !tab.url || !/^https?:\/\//i.test(tab.url)) {
        throw new Error('Reading locations are only available on normal web pages.')
      }
      const frameId = info.frameId ?? 0
      const response = await sendReadingMessage(
        tab.id,
        tab.url,
        { type: 'capture-reading-location' },
        frameId,
      )
      if (response?.error || !response?.location) {
        throw new Error(response?.error ?? 'Could not capture the selected text.')
      }
      if (frameId !== 0 && (!response.frameUrl || (info.frameUrl && info.frameUrl !== response.frameUrl))) {
        throw new Error('The embedded frame changed before the selection could be saved.')
      }
      const currentTab = await chrome.tabs.get(tab.id)
      if (currentTab.url !== tab.url) throw new Error('The page changed before the selection could be saved.')
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError) throw new Error(`Could not check your sign-in: ${authError.message}`)
      if (!user) throw new Error('Sign in from the extension options page before saving.')

      const { error } = await supabase.from('reading_locations').upsert(
        {
          user_id: user.id,
          url: tab.url,
          frame_url: frameId === 0 ? null : response.frameUrl,
          ...response.location,
        },
        { onConflict: 'user_id,url' },
      )
      if (error) throw new Error(error.message)
      await notifyReadingLocation('Reading location saved or replaced. Open the popup to return to this text.')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save the reading location.'
      console.error('Failed to save reading location:', error)
      try {
        await notifyReadingLocation(message)
      } catch (notificationError) {
        console.error('Failed to show reading location notification:', notificationError)
      }
    }
  })()
})

function isMissingTabError(error: unknown) {
  return error instanceof Error && /^No tab with id: \d+\.?$/.test(error.message)
}

function logBadgeError(error: unknown) {
  if (isMissingTabError(error)) {
    console.warn('Could not update badge because the tab no longer exists:', error)
  } else {
    console.error('Failed to update badge:', error)
  }
}

async function updateBadgeForTab(tabId: number, url: string | undefined, request: object) {
  try {
    if (badgeRequests.get(tabId) !== request) return
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
      await chrome.action.setBadgeText({ tabId, text: '' })
      return
    }

    const { data: page, error: pageError } = await supabase.from('pages').select('id, is_read').eq('url', url).maybeSingle()
    if (pageError) throw pageError
    if (badgeRequests.get(tabId) !== request) return

    if (!page) {
      await chrome.action.setBadgeText({ tabId, text: '' })
      return
    }

    let text = 'DONE'
    if (!page.is_read) {
      const { count, error: notesError } = await supabase
        .from('page_notes')
        .select('id', { count: 'exact', head: true })
        .eq('page_id', page.id)
      if (notesError) throw notesError
      if (badgeRequests.get(tabId) !== request) return
      text = count ? 'NOTE' : ''
    }

    if (!text) {
      await chrome.action.setBadgeText({ tabId, text: '' })
      return
    }

    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#FFA500' })
    if (badgeRequests.get(tabId) !== request) return
    await chrome.action.setBadgeText({ tabId, text })
  } catch (err) {
    logBadgeError(err)
  }
}

async function notifyIfPageIsRead(tabId: number, url: string, request: object) {
  try {
    const { data: page, error } = await supabase
      .from('pages').select('is_read, completed_at').eq('url', url).maybeSingle()
    if (error) throw error
    if (!page?.is_read || readNotifications.get(tabId) !== request) return

    const tab = await chrome.tabs.get(tabId)
    if ((tab.url ?? tab.pendingUrl) !== url || readNotifications.get(tabId) !== request) return
    const completion = page.completed_at
      ? `Completed: ${formatCompletionDate(page.completed_at)}.`
      : 'Completion date unavailable.'
    await notifyOperation(`${completion} ${url}`)
  } catch (error) {
    if (isMissingTabError(error)) {
      console.warn('Could not notify about a completed page because the tab no longer exists:', error)
    } else {
      console.error('Failed to notify about a completed page:', error)
    }
  } finally {
    if (readNotifications.get(tabId) === request) readNotifications.delete(tabId)
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: READING_LOCATION_MENU,
    title: 'Save reading location',
    contexts: ['selection'],
  })
})

chrome.tabs.onActivated.addListener(({ tabId }) => {
  const request = startBadgeRequest(tabId)
  void chrome.tabs.get(tabId).then((tab) => updateBadgeForTab(tabId, tab.url ?? tab.pendingUrl, request))
    .catch(logBadgeError)
})

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'loading') {
    readNotifications.delete(tabId)
  }
  if (changeInfo.status === 'complete' || changeInfo.url) {
    void updateBadgeForTab(tabId, tab.url ?? changeInfo.url, startBadgeRequest(tabId))
  }
  const url = tab.url ?? changeInfo.url
  if (changeInfo.status === 'complete' && url && /^https?:\/\//i.test(url)) {
    const request = {}
    readNotifications.set(tabId, request)
    void notifyIfPageIsRead(tabId, url, request)
  }
})

chrome.tabs.onRemoved.addListener((tabId) => {
  badgeRequests.delete(tabId)
  readNotifications.delete(tabId)
})

// Popup asks for a refresh after changing the page's read state or notes.
chrome.runtime.onMessage.addListener((message: { type?: string }) => {
  if (message?.type !== 'refresh-badge') {
    return
  }

  void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    if (tab?.id !== undefined) {
      readNotifications.delete(tab.id)
      void updateBadgeForTab(tab.id, tab.url ?? tab.pendingUrl, startBadgeRequest(tab.id))
    }
  }).catch(logBadgeError)
})
