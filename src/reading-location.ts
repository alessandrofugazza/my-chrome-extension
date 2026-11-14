export type ReadingLocation = {
  quote: string
  prefix: string
  suffix: string
}

export function findReadingLocation(text: string, location: ReadingLocation): number | null {
  if (!location.quote) return null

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

  return ambiguous ? null : bestIndex
}
