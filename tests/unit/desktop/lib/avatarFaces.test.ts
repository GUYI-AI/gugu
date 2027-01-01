import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { avatarShapePath } from '@gugu/core/shared/ui/avatarShape'
import { GROUP_MOSAIC_MEMBERS, groupMosaicSvg, type GroupMosaicTile } from '@gugu/core/shared/ui/groupMosaic'
import { personAvatarColor, personAvatarSvg, personAvatarText } from '@gugu/core/shared/ui/personAvatar'

it('cuts every avatar on the page with the shape the poster and the badge draw', () => {
  const tokens = readFileSync('apps/desktop/src/styles/tokens.css', 'utf8')
  expect(tokens.match(/--avatar-shape: url\(.*?%3Cpath d='(.*?)'/)?.[1]).toBe(avatarShapePath(100))
  expect(avatarShapePath(100)).toMatch(/^M55\.2 0c/)
})

describe('a person without a picture', () => {
  it.each([
    ['周远', '周远', '远'], ['欧阳小满', '小满', '满'], ['赵晴（市场）', '赵晴', '晴'], ['张三 Leo', '张三', '三'],
    ['Ada Stone', 'AS', 'A'], ['ada', 'A', 'A'], ['Ana María López', 'AM', 'A'], ['user42', 'U', 'U'], ['13800001234', '34', '4'],
    ['(周)', '周', '周'], ['  ', '', ''],
  ])('%s is %s, or %s where only one character fits', (name, two, one) => {
    expect([personAvatarText(name, 2), personAvatarText(name, 1)]).toEqual([two, one])
  })

  it('keeps the colour of the id through a rename, and shows one larger character below 24px', () => {
    const face = (name: string, px: number) => personAvatarSvg({ id: 'u1', name, theme: 'light', px })
    const fill = `fill="${personAvatarColor('u1', 'light')}"`
    expect(face('周远', 24)).toContain(fill)
    expect(face('林舟', 24)).toContain(fill)
    expect(face('周远', 24)).toMatch(/font-size="36".*>周远</)
    expect(face('周远', 23)).toMatch(/font-size="55".*>远</)
    expect(face(' ', 32)).not.toContain('<text')
    expect(personAvatarColor('u1', 'dark')).not.toBe(personAvatarColor('u1', 'light'))
  })

  it('shows one character where the next face covers its edge', () => {
    expect(personAvatarSvg({ id: 'u1', name: '林知夏', theme: 'dark', px: 256, stacked: true })).toContain('>夏</text>')
  })

  it('escapes what a person calls themselves', () => {
    expect(personAvatarSvg({ id: 'u1', name: '<&', theme: 'light', px: 32, label: '"<' })).toMatch(/aria-label="&#34;&#60;".*>&#60;&#38;</)
  })
})

describe('a group without a picture', () => {
  const tiles = (count: number): GroupMosaicTile[] => Array.from({ length: count }, (_, i) => ({ text: String(i), color: `#00000${i}` }))
  const boxes = (count: number, px = 100) => [...groupMosaicSvg({ tiles: tiles(count), px }).matchAll(/<rect x="(.*?)" y="(.*?)" width="(.*?)" height="(.*?)"/g)]
    .map(([, ...box]) => box.map(Number) as [number, number, number, number])

  it('shows four members', () => expect(GROUP_MOSAIC_MEMBERS).toBe(4))

  it('puts two side by side, three as one beside two, four in a square', () => {
    expect(boxes(2)).toEqual([[0, 0, 48.25, 100], [51.75, 0, 48.25, 100]])
    expect(boxes(3)).toEqual([[0, 0, 48.25, 100], [51.75, 0, 48.25, 48.25], [51.75, 51.75, 48.25, 48.25]])
    expect(boxes(4)).toEqual([[0, 0, 48.25, 48.25], [51.75, 0, 48.25, 48.25], [0, 51.75, 48.25, 48.25], [51.75, 51.75, 48.25, 48.25]])
  })

  it.each([2, 3, 4, 5, 6, 7, 8, 9])('leaves no empty cell with %i', (count) => {
    const drawn = boxes(count)
    expect(drawn).toHaveLength(count)
    const area = drawn.reduce((sum, [, , width, height]) => sum + width * height, 0)
    expect(area).toBeGreaterThan(85 * 100)
    for (const [x, y, width, height] of drawn) {
      expect(x + width).toBeLessThanOrEqual(100.001)
      expect(y + height).toBeLessThanOrEqual(100.001)
    }
  })

  it('keeps a gap of at least one pixel', () => expect(boxes(2, 16)[1]![0] - boxes(2, 16)[0]![2]).toBe(1))

  it('crops a picture to its cell', () => {
    expect(groupMosaicSvg({ tiles: [{ picture: 'https://x.test/a?b=1&c="' }, ...tiles(1)], px: 40 }))
      .toContain('href="https://x.test/a?b=1&#38;c=&#34;" preserveAspectRatio="xMidYMid slice"')
  })
})
