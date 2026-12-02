export type ReadingLocation = {
  quote: string
  prefix: string
  suffix: string
}

type ReadingMatch =
  | { status: 'found'; start: number; end: number }
  | { status: 'missing' | 'ambiguous' }

const FALLBACK_ANCHOR_LENGTH = 200

export function findReadingLocation(text: string, location: ReadingLocation): ReadingMatch {
  if (!location.quote) return { status: 'missing' }

  let bestIndex: number | null = null
  let bestScore = -1
  let ambiguous = false
  let index = text.indexOf(location.quote)

  while (index !== -1) {
    let score = 0
    for (let i = 1; i <= location.prefix.length && index - i >= 0; i++) {
      if (text[index - i] !== location.prefix[location.prefix.length - i]) break
      score++
    }
    const end = index + location.quote.length
    for (let i = 0; i < location.suffix.length && end + i < text.length; i++) {
      if (text[end + i] !== location.suffix[i]) break
      score++
    }

    if (score > bestScore) {
      bestIndex = index
      bestScore = score
      ambiguous = false
    } else if (score === bestScore) {
      ambiguous = true
    }
    index = text.indexOf(location.quote, index + 1)
  }

  if (bestIndex !== null) {
    return ambiguous
      ? { status: 'ambiguous' }
      : { status: 'found', start: bestIndex, end: bestIndex + location.quote.length }
  }

  if (location.quote.length > FALLBACK_ANCHOR_LENGTH) {
    const anchor = location.quote.slice(0, FALLBACK_ANCHOR_LENGTH)
    const start = text.indexOf(anchor)
    if (start !== -1) {
      return text.indexOf(anchor, start + 1) === -1
        ? { status: 'found', start, end: start + anchor.length }
        : { status: 'ambiguous' }
    }
  }
  return { status: 'missing' }
}
