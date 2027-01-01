import { AVATAR_PALETTE, avatarColorIndex, type AvatarTheme } from './avatarPalette.mjs'
import { AVATAR_FONT, escapeXml, graphemes } from './avatarText'

/** Below this only one character is readable. */
const TWO_CHARACTERS_FROM_PX = 24
const EAST_ASIAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const PERSON_MARK = '<circle cx="50" cy="39" r="15"/><path d="M22 80c0-16 12-26 28-26s28 10 28 26c0 3-2 5-5 5H27c-3 0-5-2-5-5z"/>'

/**
 * What a person's name leaves on their default face, at most `count` characters: the end of an East Asian name (the given
 * name), the initials of a Latin one. What follows the name in brackets is not part of it.
 */
export function personAvatarText(name: string, count: 1 | 2): string {
  const bare = name.replace(/[(（[【].*?[)）\]】]/gu, ' ').trim() || name.trim()
  const characters = graphemes(bare).filter((character) => character.trim())
  const eastAsian = characters.filter((character) => EAST_ASIAN.test(character))
  if (eastAsian.length) return eastAsian.slice(-count).join('')
  const words = bare.match(/\p{L}[\p{L}\p{M}]*/gu)
  if (words) return words.slice(0, count).map((word) => graphemes(word)[0]!.toUpperCase()).join('')
  return characters.slice(-count).join('')
}

/** The fill a person's name stands on, fixed by their id. */
export const personAvatarColor = (id: string, theme: AvatarTheme): string => AVATAR_PALETTE[avatarColorIndex(id)]![theme].background

/**
 * A person's default face: their name in white on their own colour, a full square (whoever draws it cuts the avatar shape).
 * `stacked`: the next face covers its edge, so one character, as on a small one.
 */
export function personAvatarSvg({ id, name, theme, px, label, stacked }: { id: string; name: string; theme: AvatarTheme; px: number; label?: string; stacked?: boolean }): string {
  const two = px >= TWO_CHARACTERS_FROM_PX && !stacked
  const text = personAvatarText(name, two ? 2 : 1)
  const inner = text
    ? `<text x="50" y="50" dominant-baseline="central" text-anchor="middle" fill="#fff" font-family="${AVATAR_FONT}" font-size="${two ? 36 : 55}" font-weight="500">${escapeXml(text)}</text>`
    : `<g fill="#fff">${PERSON_MARK}</g>`
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img"${label ? ` aria-label="${escapeXml(label)}"` : ''} viewBox="0 0 100 100" width="${px}" height="${px}">`
    + `<rect width="100" height="100" fill="${personAvatarColor(id, theme)}"/>${inner}</svg>`
}
