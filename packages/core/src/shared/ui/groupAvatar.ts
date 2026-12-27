import { AVATAR_PALETTE, avatarColorIndex, type AvatarTheme } from './avatarPalette.mjs'

/**
 * The colours of a group's default face, fixed by its id so every member and surface sees the same. It takes one of the
 * twelve identity hues people and agents take: a hairline ring and initials on a white disc (dark theme: a slate one).
 * `badge` is that hue's deep shade, for the # a topic adds to the face.
 */
export function groupAvatarColors(id: string, theme: AvatarTheme) {
  const { groupStroke, groupText, background } = AVATAR_PALETTE[avatarColorIndex(id)]![theme]
  return { color: groupText, strokeColor: groupStroke, disc: theme === 'light' ? '#fff' : '#1b202b', badge: background }
}

/** The # a topic adds to its conversation's face, as a 24-unit square: that hue's deep disc under a white #. The face in
 *  the app and the bitmap an OS notification holds both draw this. */
export function topicBadgeMarkup(badge: string): string {
  return `<circle cx="12" cy="12" r="12" fill="${badge}"/>`
    + '<path fill="none" stroke="#fff" stroke-width="2.16" stroke-linecap="round" d="M6.24 9.84h11.52M6.24 14.16h11.52M10.56 5.52 9.12 18.48M14.88 5.52l-1.44 12.96"/>'
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** At most two visible graphemes; multiword English names use the first two initials. */
export function groupAvatarDefaultText(name: string): string {
  const trimmed = name.trim()
  const words = trimmed.split(/\s+/)
  if (words.length > 1 && /^[\x20-\x7e]+$/.test(trimmed) && words.every((word) => /^[A-Za-z]/.test(word))) {
    return words.slice(0, 2).map((word) => word[0]!.toUpperCase()).join('')
  }
  return Array.from(segmenter.segment(trimmed), ({ segment }) => segment)
    .filter((grapheme) => !/^\s+$/.test(grapheme)).slice(0, 2).join('')
}

/** The shared face always uses one line, even when called directly with a full name. */
function groupAvatarTextLines(text: string): string[] {
  const shown = groupAvatarDefaultText(text)
  return shown ? [shown] : []
}

const SIZE = 208
const STROKE = 6.5
// Keep the existing text/mark threshold; two characters fit on one readable line at every text size.
const TEXT_FROM_PX = 24
// Color-emoji fallback fonts have wider advances and taller glyph boxes than the text face.
const fontSizeFor = (text: string, count: number) => /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(text)
  ? (count === 1 ? 76 : 50) : count === 1 ? 116 : /[a-z]/i.test(text) ? 88 : 82
const FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', 'Noto Sans CJK SC', sans-serif"
const GROUP_MARK = '<circle cx="90" cy="82" r="21"/><path d="M52 146c0-21 17-34 38-34s38 13 38 34c0 4-3 7-7 7H59c-4 0-7-3-7-7z"/>'
  + '<circle cx="136" cy="92" r="15"/><path d="M137 116c13 2 23 12 23 28 0 4-3 7-7 7h-17c1-2 1-4 1-6 0-11-5-20-12-27 4-2 8-2 12-2z"/>'

const escapeXml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/**
 * A solid disc with a 1/32 diameter outline; the stroke stays visible at small sizes. The label names the face for a
 * screen reader.
 */
export function groupAvatarSvg({ color, strokeColor, disc, text = '', px, label }: { color: string; strokeColor: string; disc: string; text?: string; px: number; label?: string }): string {
  const lines = px < TEXT_FROM_PX ? [] : groupAvatarTextLines(text)
  const count = lines.reduce((sum, line) => sum + Array.from(segmenter.segment(line)).length, 0)
  const fontSize = fontSizeFor(lines.join(''), count)
  const stroke = Math.max(STROKE, (SIZE / px) * 0.875)
  const inner = lines.length
    ? `<g fill="${color}" font-family="${FONT}" font-size="${fontSize}" font-weight="500" text-anchor="middle">${lines.map((line) =>
      `<text x="${SIZE / 2}" y="${SIZE / 2}" dominant-baseline="central">${escapeXml(line)}</text>`).join('')}</g>`
    : `<g fill="${color}">${GROUP_MARK}</g>`
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img"${label ? ` aria-label="${escapeXml(label)}"` : ''} viewBox="0 0 ${SIZE} ${SIZE}" width="${px}" height="${px}">`
    + `<circle cx="${SIZE / 2}" cy="${SIZE / 2}" r="${(SIZE - stroke) / 2}" fill="${disc}" stroke="${strokeColor}" stroke-width="${stroke}"/>${inner}</svg>`
}
