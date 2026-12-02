export const NATIVE_HOST = 'com.my_chrome_extension.windows'

export type WindowNameRequest = { action: 'get-name' } | { action: 'set-name'; name: string }

type SnapshotTab = { url: string; pinned: boolean; active: boolean; group: number | null }
type SnapshotGroup = { title: string; color: `${chrome.tabGroups.Color}`; collapsed: boolean }
type SnapshotWindow = {
  name: string
  state: Exclude<`${chrome.windows.WindowState}`, 'locked-fullscreen'>
  left?: number
  top?: number
  width?: number
  height?: number
  tabs: SnapshotTab[]
  groups: SnapshotGroup[]
}
type Snapshot = { version: 1; savedAt: string; windows: SnapshotWindow[] }

async function nativeMessage(message: object): Promise<Record<string, unknown>> {
  const result: unknown = await chrome.runtime.sendNativeMessage(NATIVE_HOST, message)
  if (!result || typeof result !== 'object') throw new Error('The native helper returned an invalid response.')
  const response = result as Record<string, unknown>
  if (typeof response.error === 'string') throw new Error(response.error)
  return response
}

async function windowName(windowId: number, request: WindowNameRequest): Promise<string> {
  const token = crypto.randomUUID()
  const bridgeUrl = chrome.runtime.getURL('window-bridge.html')
  let tabId: number | undefined
  let timeout: ReturnType<typeof setTimeout>
  let listener: (message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response: object) => void) => void
  const result = new Promise<string>((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('Timed out waiting for the Chrome window-name helper.')), 45000)
    listener = (message, sender, sendResponse) => {
      if (!isRecord(message) || message.token !== token || sender.tab?.windowId !== windowId || !sender.url?.startsWith(`${bridgeUrl}?`)) return
      if (message.type === 'window-bridge-ready') {
        sendResponse({ request })
      } else if (message.type === 'window-bridge-complete') {
        sendResponse({ received: true })
        if (isRecord(message.result) && typeof message.result.error === 'string') reject(new Error(message.result.error))
        else if (isRecord(message.result) && typeof message.result.name === 'string') resolve(message.result.name)
        else reject(new Error('The native helper returned an invalid window name.'))
      }
    }
    chrome.runtime.onMessage.addListener(listener)
  })
  try {
    const tab = await chrome.tabs.create({ windowId, active: false, url: `${bridgeUrl}?token=${token}` })
    tabId = tab.id
    if (tabId === undefined) throw new Error('Could not create the temporary window-name tab.')
    return await result
  } finally {
    clearTimeout(timeout!)
    chrome.runtime.onMessage.removeListener(listener!)
    if (tabId !== undefined) await chrome.tabs.remove(tabId)
  }
}

async function captureWindow(window: chrome.windows.Window): Promise<SnapshotWindow> {
  if (window.id === undefined || !window.tabs?.length || !window.state) throw new Error('A Chrome window is missing tabs or window details.')
  if (window.state === 'locked-fullscreen') throw new Error('Locked fullscreen windows cannot be saved.')
  const groups: SnapshotGroup[] = []
  const groupIndexes = new Map<number, number>()
  const tabs: SnapshotTab[] = []
  for (const tab of window.tabs) {
    const url = tab.pendingUrl || tab.url
    if (!url) throw new Error('A tab URL is unavailable. Wait for the tab to load and try again.')
    let group: number | null = null
    if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
      const existing = groupIndexes.get(tab.groupId)
      if (existing !== undefined) group = existing
      else {
        const info = await chrome.tabGroups.get(tab.groupId)
        group = groups.length
        groupIndexes.set(tab.groupId, group)
        groups.push({ title: info.title ?? '', color: info.color, collapsed: info.collapsed })
      }
    }
    tabs.push({ url, pinned: tab.pinned, active: tab.active, group })
  }
  let name: string
  await chrome.windows.update(window.id, { focused: true })
  try {
    name = await windowName(window.id, { action: 'get-name' })
  } finally {
    if (window.state === 'minimized') await chrome.windows.update(window.id, { state: 'minimized' })
  }
  return { name, state: window.state, left: window.left, top: window.top, width: window.width, height: window.height, tabs, groups }
}

export async function saveWindowSnapshot(): Promise<{ path: string; windows: number; tabs: number }> {
  const initial = (await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }))
    .filter((window) => !window.incognito)
  if (!initial.length) throw new Error('There are no normal Chrome windows to save.')
  const windows: SnapshotWindow[] = []
  const originallyFocused = initial.find((window) => window.focused)?.id
  try {
    for (const window of initial) windows.push(await captureWindow(window))
  } finally {
    if (originallyFocused !== undefined) await chrome.windows.update(originallyFocused, { focused: true })
  }
  const current = (await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }))
    .filter((window) => !window.incognito)
  const signature = (items: chrome.windows.Window[]) => JSON.stringify(items.map((window) => ({
    id: window.id, state: window.state, left: window.left, top: window.top, width: window.width, height: window.height,
    tabs: window.tabs?.map((tab) => ({ id: tab.id, url: tab.pendingUrl || tab.url, pinned: tab.pinned, active: tab.active, groupId: tab.groupId })),
  })).sort((a, b) => (a.id ?? 0) - (b.id ?? 0)))
  if (signature(initial) !== signature(current)) throw new Error('The Chrome windows changed while saving. Try again without changing them.')
  const snapshot: Snapshot = { version: 1, savedAt: new Date().toISOString(), windows }
  if (new TextEncoder().encode(JSON.stringify(snapshot)).length > 900000) {
    throw new Error('The snapshot is too large for Chrome native messaging.')
  }
  const response = await nativeMessage({ action: 'save', snapshot })
  if (typeof response.path !== 'string') throw new Error('The native helper did not confirm the snapshot path.')
  return { path: response.path, windows: windows.length, tabs: windows.reduce((total, window) => total + window.tabs.length, 0) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateSnapshot(value: unknown): asserts value is Snapshot {
  if (!isRecord(value) || value.version !== 1 || typeof value.savedAt !== 'string' || !Array.isArray(value.windows) || !value.windows.length) {
    throw new Error('The snapshot file has an invalid format or version.')
  }
  const colors = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']
  const states = ['normal', 'minimized', 'maximized', 'fullscreen']
  for (const window of value.windows) {
    if (!isRecord(window) || typeof window.name !== 'string' || typeof window.state !== 'string' || !states.includes(window.state)
      || !Array.isArray(window.tabs) || !window.tabs.length || !Array.isArray(window.groups)) {
      throw new Error('A window in the snapshot is invalid.')
    }
    for (const key of ['left', 'top', 'width', 'height']) {
      const dimension = window[key]
      if (dimension !== undefined && (typeof dimension !== 'number' || !Number.isInteger(dimension) || ((key === 'width' || key === 'height') && dimension <= 0))) {
        throw new Error('A window position or size in the snapshot is invalid.')
      }
    }
    for (const group of window.groups) {
      if (!isRecord(group) || typeof group.title !== 'string' || typeof group.collapsed !== 'boolean'
        || typeof group.color !== 'string' || !colors.includes(group.color)) throw new Error('A tab group in the snapshot is invalid.')
    }
    let active = 0
    let seenUnpinned = false
    let previousGroup: number | null = null
    const finishedGroups = new Set<number>()
    const usedGroups = new Set<number>()
    for (const tab of window.tabs) {
      if (!isRecord(tab) || typeof tab.url !== 'string' || !URL.canParse(tab.url)
        || typeof tab.pinned !== 'boolean' || typeof tab.active !== 'boolean'
        || !(tab.group === null || (typeof tab.group === 'number' && Number.isInteger(tab.group) && tab.group >= 0 && tab.group < window.groups.length))) {
        throw new Error('A tab in the snapshot is invalid.')
      }
      if (tab.pinned && (seenUnpinned || tab.group !== null)) throw new Error('The saved tab order or grouping is invalid.')
      if (!tab.pinned) seenUnpinned = true
      if (previousGroup !== null && previousGroup !== tab.group) finishedGroups.add(previousGroup)
      if (typeof tab.group === 'number') {
        if (finishedGroups.has(tab.group)) throw new Error('A saved tab group is not contiguous.')
        usedGroups.add(tab.group)
      }
      previousGroup = tab.group
      if (tab.active) active++
    }
    if (active !== 1) throw new Error('Each saved window must have exactly one active tab.')
    if (usedGroups.size !== window.groups.length) throw new Error('A saved tab group has no tabs.')
  }
}

type WindowNameFailure = { index: number; name: string; error: string }

export async function restoreWindowSnapshot(): Promise<{ windows: number; tabs: number; repositioned: number; nameFailures: WindowNameFailure[] }> {
  const response = await nativeMessage({ action: 'load' })
  const snapshot = response.snapshot
  validateSnapshot(snapshot)
  let created = 0
  let repositioned = 0
  const nameFailures: WindowNameFailure[] = []
  const createdWindows: { window: SnapshotWindow; windowId: number; firstTabId: number }[] = []
  try {
    for (const [index, window] of snapshot.windows.entries()) {
      const options: chrome.windows.CreateData = { url: 'about:blank', focused: true, type: 'normal' }
      let createdWindow: chrome.windows.Window | undefined
      try {
        createdWindow = await chrome.windows.create({
          ...options, left: window.left, top: window.top, width: window.width, height: window.height,
        })
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'Invalid value for bounds. Bounds must be at least 50% within visible screen space.') throw error
        createdWindow = await chrome.windows.create(options)
        repositioned++
      }
      if (createdWindow?.id === undefined || createdWindow.tabs?.[0]?.id === undefined) throw new Error('Chrome did not return the new window and tab.')
      created++
      const windowId = createdWindow.id
      const firstTabId = createdWindow.tabs[0].id
      createdWindows.push({ window, windowId, firstTabId })
      if (window.name) {
        try {
          await windowName(windowId, { action: 'set-name', name: window.name })
        } catch (error) {
          nameFailures.push({ index: index + 1, name: window.name, error: error instanceof Error ? error.message : String(error) })
        }
      }
    }

    for (const { window, windowId, firstTabId } of createdWindows) {
      const first = window.tabs[0]
      const ids = [firstTabId]
      await chrome.tabs.update(firstTabId, { url: first.url })
      if (first.pinned) await chrome.tabs.update(ids[0], { pinned: true })
      for (const tab of window.tabs.slice(1)) {
        const createdTab = await chrome.tabs.create({ windowId, url: tab.url, active: false, pinned: tab.pinned })
        if (createdTab.id === undefined) throw new Error('Chrome did not return a newly created tab.')
        ids.push(createdTab.id)
      }
      for (const [index, group] of window.groups.entries()) {
        const groupTabs = ids.filter((_, tabIndex) => window.tabs[tabIndex].group === index)
        if (!groupTabs.length) throw new Error('A saved tab group has no tabs.')
        const groupId = await chrome.tabs.group({
          tabIds: [groupTabs[0], ...groupTabs.slice(1)],
          createProperties: { windowId },
        })
        await chrome.tabGroups.update(groupId, group)
      }
      await chrome.tabs.update(ids[window.tabs.findIndex((tab) => tab.active)], { active: true })
      if (window.state !== 'normal') await chrome.windows.update(windowId, { state: window.state })
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const positionInfo = repositioned ? ` ${repositioned} window(s) used default screen positions.` : ''
    const nameInfo = nameFailures.length ? ` Window naming failures: ${nameFailures.map((failure) => `#${failure.index} "${failure.name}": ${failure.error}`).join('; ')}.` : ''
    throw new Error(`Restore stopped after creating ${created} window(s); some tabs may not have opened. Existing windows were not closed.${positionInfo}${nameInfo} ${detail}`)
  }
  return { windows: snapshot.windows.length, tabs: snapshot.windows.reduce((total, window) => total + window.tabs.length, 0), repositioned, nameFailures }
}
