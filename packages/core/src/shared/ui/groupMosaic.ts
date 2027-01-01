import { AVATAR_FONT, escapeXml } from './avatarText'

/** How many members a group's default face shows, those who joined first; the layouts below go up to 9. */
export const GROUP_MOSAIC_MEMBERS = 4
/** One member alone would look like that person, not like a group. */
export const GROUP_MOSAIC_FROM = 2

/** Tiles in each row, by how many there are: every row fills the width, so no cell stays empty. Three go one beside two. */
const ROWS: Readonly<Record<number, readonly number[]>> = {
  2: [2], 3: [1, 2], 4: [2, 2], 5: [2, 3], 6: [3, 3], 7: [2, 2, 3], 8: [2, 3, 3], 9: [3, 3, 3],
}

/** A member in the mosaic: their picture, or one character on their colour. */
export type GroupMosaicTile = { picture: string } | { text: string; color: string }

/** The members of a group side by side, a full square (whoever draws it cuts the avatar shape); the gaps stay clear. */
export function groupMosaicSvg({ tiles, px, label }: { tiles: readonly GroupMosaicTile[]; px: number; label?: string }): string {
  const rows = ROWS[tiles.length]
  if (!rows) throw new Error(`[Avatar] no group mosaic of ${tiles.length}`)
  const gap = Math.max(1, px * 0.035)
  const span = (count: number) => (px - gap * (count - 1)) / count
  const fontSize = (px / Math.max(rows.length, ...rows)) * 0.58
  const sideways = tiles.length === 3
  let next = 0
  const cells = rows.flatMap((count, line) => Array.from({ length: count }, (_, place) => {
    const across = { at: place * (span(count) + gap), size: span(count) }
    const down = { at: line * (span(rows.length) + gap), size: span(rows.length) }
    const [x, y] = sideways ? [down, across] : [across, down]
    return cell(tiles[next++]!, { x: x.at, y: y.at, width: x.size, height: y.size }, fontSize)
  }))
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img"${label ? ` aria-label="${escapeXml(label)}"` : ''} viewBox="0 0 ${px} ${px}" width="${px}" height="${px}">${cells.join('')}</svg>`
}

function cell(tile: GroupMosaicTile, box: { x: number; y: number; width: number; height: number }, fontSize: number): string {
  const at = Object.entries(box).map(([name, value]) => `${name}="${+value.toFixed(3)}"`).join(' ')
  if ('picture' in tile) return `<image ${at} href="${escapeXml(tile.picture)}" preserveAspectRatio="xMidYMid slice"/>`
  return `<rect ${at} fill="${tile.color}"/><text x="${+(box.x + box.width / 2).toFixed(3)}" y="${+(box.y + box.height / 2).toFixed(3)}" dominant-baseline="central" text-anchor="middle"`
    + ` fill="#fff" font-family="${AVATAR_FONT}" font-size="${+fontSize.toFixed(2)}" font-weight="500">${escapeXml(tile.text)}</text>`
}
