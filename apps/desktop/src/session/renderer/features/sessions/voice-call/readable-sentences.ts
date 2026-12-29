export interface SpokenText {
  offset: number
  inCode: boolean
}

// A semicolon ends a sentence only after a word, a closing mark or inline code, and the ASCII one only before a space:
// not in a URL, a face such as ;) or (；´д｀), or an entity such as &amp;.
const sentenceEnd = /[。！？!?\n]|\.(?=\s)|(?<=[\p{L}\p{N}\p{Pe}\p{Pf}"'%`])(?<!&#?\w+)(?:；|;(?=\s))/u

// A Markdown link, or what may become one at the end of the text so far. Brackets with no address after them are prose.
const partialLink = /\[[^\]\n]*(?:$|\](?:$|\([^)\n]*(?:$|\))))/g
const masked = (part: string) => '`'.repeat(part.length)

/** Keep a cursor in the raw reply so partial lines and code fences survive streaming updates. */
export function readableSentences(text: string, cursor: SpokenText, ended: boolean): string[] {
  if (text.length < cursor.offset) return []
  const sentences: string[] = []
  while (cursor.offset < text.length) {
    const tail = text.slice(cursor.offset)
    if (tail.startsWith('```')) {
      const newline = tail.indexOf('\n')
      if (newline < 0 && !ended) break
      cursor.inCode = !cursor.inCode
      cursor.offset += newline < 0 ? tail.length : newline + 1
      continue
    }
    if (cursor.inCode) {
      const newline = tail.indexOf('\n')
      if (newline < 0) break
      cursor.offset += newline + 1
      continue
    }
    // Punctuation inside inline code or a link is not the sentence's, and either may still be arriving.
    const boundary = tail.replace(/`[^`\n]*`?/g, masked).replace(partialLink, masked).search(sentenceEnd)
    if (boundary < 0 && !ended) break
    const raw = boundary < 0 ? tail : tail.slice(0, boundary + 1)
    cursor.offset += raw.length
    const sentence = raw.replace(/`[^`]*`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^[\s#*>-]+/, '').trim()
    if (/[\p{L}\p{N}]/u.test(sentence)) {
      const chars = Array.from(sentence)
      for (let i = 0; i < chars.length; i += 200) sentences.push(chars.slice(i, i + 200).join(''))
    }
  }
  return sentences
}
