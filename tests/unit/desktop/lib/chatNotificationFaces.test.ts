// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { AVATAR_PALETTE, avatarColorIndex } from '@gugu/core/shared/ui/avatarPalette.mjs'
import { defaultGroupFaceSvg } from '../../../../apps/desktop/src/lib/chatNotificationFaces'

const shades = AVATAR_PALETTE[avatarColorIndex('group-7')]!

describe('defaultGroupFaceSvg', () => {
  it('takes the identity hue of the group id, so renaming never changes its colours', () => {
    const before = defaultGroupFaceSvg({ id: 'group-7', name: 'Alpha' }, 'light')
    const after = defaultGroupFaceSvg({ id: 'group-7', name: 'Beta' }, 'light')
    for (const svg of [before, after]) {
      expect(svg).toContain(`stroke="${shades.light.groupStroke}"`)
      expect(svg).toContain(`fill="${shades.light.groupText}"`)
    }
    expect(before).toContain('>Al<')
    expect(after).toContain('>Be<')
  })

  it('has no CSS variables, because an SVG loaded as an image cannot see the page', () => {
    expect(defaultGroupFaceSvg({ id: 'group-7', name: 'Alpha' }, 'light')).not.toContain('var(')
  })

  it('sits on a solid disc of the theme so the OS can draw it over any background', () => {
    expect(defaultGroupFaceSvg({ id: 'group-7', name: 'Alpha' }, 'light')).toContain('<circle cx="104" cy="104" r="100.75" fill="#fff"')
    const dark = defaultGroupFaceSvg({ id: 'group-7', name: 'Alpha' }, 'dark')
    expect(dark).toContain('fill="#1b202b"')
    expect(dark).toContain(`stroke="${shades.dark.groupStroke}"`)
  })
})
