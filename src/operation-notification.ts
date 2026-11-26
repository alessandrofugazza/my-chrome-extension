export async function notifyOperation(message: string) {
  try {
    await chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon.png',
      title: 'Page notes',
      message,
    })
  } catch (error) {
    console.error('Failed to show operation notification:', error)
  }
}
