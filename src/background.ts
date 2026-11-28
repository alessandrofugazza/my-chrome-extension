import { supabase } from './supabase'
import { sendReadingMessage } from './send-reading-message'

const READING_LOCATION_MENU = 'save-reading-location'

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
      if (info.frameId && info.frameId !== 0) {
        throw new Error('Select text in the main page, not in an embedded frame.')
      }

      const response = await sendReadingMessage(
        tab.id,
        tab.url,
        { type: 'capture-reading-location' },
      )
      if (response?.error || !response?.location) {
        throw new Error(response?.error ?? 'Could not capture the selected text.')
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

function logBadgeError(error: unknown) {
  if (error instanceof Error && /^No tab with id: \d+\.?$/.test(error.message)) {
    console.warn('Could not update badge because the tab no longer exists:', error)
  } else {
    console.error('Failed to update badge:', error)
  }
}

async function updateBadgeForTab(tabId: number, url: string | undefined) {
  try {
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
      await chrome.action.setBadgeText({ tabId, text: '' })
      return
    }

    const { data: page } = await supabase.from('pages').select('id').eq('url', url).maybeSingle()

    if (!page) {
      await chrome.action.setBadgeText({ tabId, text: '' })
      return
    }

    const { count } = await supabase
      .from('page_notes')
      .select('id', { count: 'exact', head: true })
      .eq('page_id', page.id)

    if (!count) {
      await chrome.action.setBadgeText({ tabId, text: '' })
      return
    }

    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#FFA500' })
    await chrome.action.setBadgeText({ tabId, text: 'NOTE' })
  } catch (err) {
    logBadgeError(err)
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
  void chrome.tabs.get(tabId).then((tab) => updateBadgeForTab(tabId, tab.url ?? tab.pendingUrl))
    .catch(logBadgeError)
})

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' || changeInfo.url) {
    void updateBadgeForTab(tabId, tab.url ?? changeInfo.url)
  }
})

// Popup asks for a refresh right after it changes notes for the active tab.
chrome.runtime.onMessage.addListener((message: { type?: string }) => {
  if (message?.type !== 'refresh-badge') {
    return
  }

  void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    if (tab?.id !== undefined) {
      void updateBadgeForTab(tab.id, tab.url ?? tab.pendingUrl)
    }
  }).catch(logBadgeError)
})
