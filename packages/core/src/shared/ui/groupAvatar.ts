import { BODY_COLORS } from './avatarPalette.mjs'

// Phone groups and message senders share the twelve identity hues.
export function groupAvatarThemeColors(index: number) {
  return { color: `var(--avatar-group-text-${index + 1})`, strokeColor: `var(--avatar-group-stroke-${index + 1})` }
}

/** Which of the colours a group gets: fixed by its id, so every member and surface sees the same. */
export function groupAvatarColorIndex(chatId: string, colors = BODY_COLORS.length): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < chatId.length; i++) hash = Math.imul(hash ^ chatId.charCodeAt(i), 0x01000193)
  return (hash >>> 0) % colors
}

// Use the same ink for initials and outline. OS notifications need the resolved values.
export function desktopGroupAvatarColors(chatId: string, read = (token: string) => 'var(' + token + ')') {
  const index = groupAvatarColorIndex(chatId, 8) + 1
  return { color: read('--desktop-group-ink-' + index), disc: read('--desktop-group-disc') }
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
const fontSizeFor = (text: string, count: number, desktop: boolean) => /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(text)
  ? (count === 1 ? 76 : 50) : count === 1 ? 116 : !desktop ? 80 : /[a-z]/i.test(text) ? 88 : 82
const FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', 'Noto Sans CJK SC', sans-serif"
const GROUP_MARK = '<circle cx="90" cy="82" r="21"/><path d="M52 146c0-21 17-34 38-34s38 13 38 34c0 4-3 7-7 7H59c-4 0-7-3-7-7z"/>'
  + '<circle cx="136" cy="92" r="15"/><path d="M137 116c13 2 23 12 23 28 0 4-3 7-7 7h-17c1-2 1-4 1-6 0-11-5-20-12-27 4-2 8-2 12-2z"/>'

const escapeXml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/**
 * Desktop faces have a solid disc with a 1/32 diameter outline. Phone outlines sit directly on the row.
 * The stroke stays visible at small sizes. The label names the face for a screen reader.
 */
export function groupAvatarSvg({ color, strokeColor = color, disc, text = '', px, label }: { color: string; strokeColor?: string; disc?: string; text?: string; px: number; label?: string }): string {
  const desktop = disc !== undefined
  const lines = px < TEXT_FROM_PX ? [] : groupAvatarTextLines(text)
  const count = lines.reduce((sum, line) => sum + Array.from(segmenter.segment(line)).length, 0)
  const fontSize = fontSizeFor(lines.join(''), count, desktop)
  const stroke = Math.max(STROKE, (SIZE / px) * (desktop ? 0.875 : 1.5))
  const inner = lines.length
    ? `<g fill="${color}" font-family="${FONT}" font-size="${fontSize}" font-weight="500" text-anchor="middle">${lines.map((line) =>
      `<text x="${SIZE / 2}" y="${SIZE / 2}" dominant-baseline="central">${escapeXml(line)}</text>`).join('')}</g>`
    : `<g fill="${color}">${GROUP_MARK}</g>`
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img"${label ? ` aria-label="${escapeXml(label)}"` : ''} viewBox="0 0 ${SIZE} ${SIZE}" width="${px}" height="${px}">`
    + `<circle cx="${SIZE / 2}" cy="${SIZE / 2}" r="${(SIZE - stroke) / 2}" fill="${disc ?? 'none'}" stroke="${strokeColor}" stroke-width="${stroke}"/>${inner}</svg>`
}
