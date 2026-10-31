const HIDDEN_POSTS_PATTERN =
  /^\s*u\/([\w-]+) likes to keep their posts hidden, but check out their stats to learn more about them\.?\s*$/i

function matchHiddenPostsText(el: Element): RegExpMatchArray | null {
  return (el.textContent ?? '').match(HIDDEN_POSTS_PATTERN)
}

function replaceText(el: Element, username: string) {
  const query = encodeURIComponent(`site:reddit.com "u/${username}"`)

  const link = document.createElement('a')
  link.href = `https://www.google.com/search?q=${query}`
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.textContent = 'find this fucker with Google'

  el.replaceChildren(`u/${username} can such a dick, but you can `, link, '.')
}

// Reddit renders much of its UI inside shadow roots, so walk those too.
function processRoot(root: Document | ShadowRoot) {
  root.querySelectorAll('*').forEach((el) => {
    if (el.shadowRoot) {
      processRoot(el.shadowRoot)
    }

    const match = matchHiddenPostsText(el)
    if (!match) {
      return
    }

    // Only act on the deepest element holding the whole sentence.
    if (Array.from(el.children).some((child) => matchHiddenPostsText(child))) {
      return
    }

    replaceText(el, match[1])
  })
}

if (window.location.hostname.endsWith('reddit.com')) {
  let scheduled = false

  const schedule = () => {
    if (scheduled) {
      return
    }
    scheduled = true
    setTimeout(() => {
      scheduled = false
      processRoot(document)
    }, 200)
  }

  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
  })

  schedule()
}
