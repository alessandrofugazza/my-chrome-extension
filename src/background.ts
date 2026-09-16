import { supabase } from './supabase'

async function updateBadgeForTab(tabId: number, url: string | undefined) {
  if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
    await chrome.action.setBadgeText({ tabId, text: '' })
    return
  }

  try {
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
    console.error('Failed to update badge', err)
  }
}

chrome.runtime.onInstalled.addListener(() => {
  console.log('Extension installed')
})

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs.get(tabId).then((tab) => updateBadgeForTab(tabId, tab.url ?? tab.pendingUrl))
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
  })
})
