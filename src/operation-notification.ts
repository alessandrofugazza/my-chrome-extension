export async function notifyOperation(message: string, outcome: 'success' | 'failure', title = 'Page notes') {
  try {
    await chrome.notifications.create({
      type: 'basic',
      iconUrl: outcome === 'success' ? 'icons/success.png' : 'icons/failure.png',
      title,
      message,
    })
  } catch (error) {
    console.error('Failed to show operation notification:', error)
  }
}
