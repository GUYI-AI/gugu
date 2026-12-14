import { foldNameKey } from '@shared/core/search'

const DAY = 86_400_000
/** A hit's time weight halves every two weeks: an old hit gives way to a new one at the same level. */
const HALF_LIFE_DAYS = 14

const fold = (value: string) => foldNameKey(value).key

/** Whether `phrase` stands in `text` as whole words. Only a Latin letter or digit at the phrase's edge needs a boundary there. */
function standsAlone(text: string, phrase: string): boolean {
  const needsLeft = /^[\p{Script=Latin}\p{N}]/u.test(phrase)
  const needsRight = /[\p{Script=Latin}\p{N}]$/u.test(phrase)
  for (let at = text.indexOf(phrase); at !== -1; at = text.indexOf(phrase, at + 1)) {
    // Give the anchored tests up to two UTF-16 units so a supplementary letter is not a word break.
    const end = at + phrase.length
    const opens = !needsLeft || !/[\p{L}\p{N}]$/u.test(text.slice(Math.max(0, at - 2), at))
    const closes = !needsRight || !/^[\p{L}\p{N}]/u.test(text.slice(end, end + 2))
    if (opens && closes) return true
  }
  return false
}

/**
 * How well a text matches the words, the first part of a hit's relevance. 3: the words as one phrase, standing as whole
 * words; 2: the phrase inside longer words; 1: every word, apart; 0: none of these (the database matched what this does
 * not see, a file's stored name).
 */
export function hitLevel(text: string, query: string): number {
  const words = query.trim().split(/\s+/).filter(Boolean)
  const folded = fold(text)
  if (!words.length || !fold(query)) return 0
  if (folded.includes(fold(query))) {
    const spaced = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')
    return standsAlone(spaced(text), spaced(words.join(' '))) ? 3 : 2
  }
  return words.every((word) => folded.includes(fold(word))) ? 1 : 0
}

export interface RankFacts {
  /** The text the words were found in: a message whole, a task turn the stretch around them. */
  text: string
  /** Milliseconds of when it was said. */
  at: number
  /** It @-mentions the person searching. */
  mentionsMe: boolean
  /** Said somewhere close to them: a direct chat or a pinned conversation. */
  close: boolean
}

/**
 * Relevance when searching everywhere (the approved design: hit level, then time decay, @me and closeness). The level
 * weighs most: a whole-word hit from months ago still comes before a hit inside a longer word from today.
 */
export function relevance(facts: RankFacts, query: string, now: number): number {
  const ageDays = Math.max(0, now - facts.at) / DAY
  return 2 * hitLevel(facts.text, query) + 1.5 * 0.5 ** (ageDays / HALF_LIFE_DAYS)
    + (facts.mentionsMe ? 1 : 0) + (facts.close ? 0.5 : 0)
}
