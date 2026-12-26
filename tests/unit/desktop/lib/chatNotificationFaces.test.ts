// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { groupAvatarColorIndex } from '@gugu/core/shared/ui/groupAvatar'
import { defaultGroupFaceSvg } from '../../../../apps/desktop/src/lib/chatNotificationFaces'

const theme: Record<string, string> = {}
for (let i = 1; i <= 8; i++) theme[`--desktop-group-ink-${i}`] = `#000${i}aa`
theme['--desktop-group-disc'] = '#123456'
const read = (name: string) => theme[name] ?? ''

describe('defaultGroupFaceSvg', () => {
  it('is seeded by the group id, so renaming never changes its colours', () => {
    const before = defaultGroupFaceSvg({ id: 'group-7', name: 'Alpha' }, read)
    const after = defaultGroupFaceSvg({ id: 'group-7', name: 'Beta' }, read)
    const index = groupAvatarColorIndex('group-7', 8) + 1
    for (const svg of [before, after]) {
      expect(svg).toContain(theme[`--desktop-group-ink-${index}`])
      expect(svg).toContain(`stroke="${theme[`--desktop-group-ink-${index}`]}"`)
    }
    expect(before).toContain('>Al<')
    expect(after).toContain('>Be<')
  })

  it('has no CSS variables left, because an SVG loaded as an image cannot see the page', () => {
    expect(defaultGroupFaceSvg({ id: 'group-7', name: 'Alpha' }, read)).not.toContain('var(')
  })

  it('sits on a solid disc so the OS can draw it over any background', () => {
    expect(defaultGroupFaceSvg({ id: 'group-7', name: 'Alpha' }, read)).toContain('<circle cx="104" cy="104" r="100.75" fill="#123456"')
  })

  it('refuses to invent a colour when a theme token cannot be read', () => {
    expect(() => defaultGroupFaceSvg({ id: 'group-7', name: 'Alpha' }, () => '')).toThrow(/Theme token --desktop-group-ink-\d+ is not defined/)
    expect(() => defaultGroupFaceSvg({ id: 'group-7', name: 'Alpha' }, (name) => name === '--desktop-group-disc' ? '' : read(name))).toThrow('--desktop-group-disc')
  })
})
