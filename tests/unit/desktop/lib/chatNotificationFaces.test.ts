// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { AVATAR_PALETTE, avatarColorIndex } from '@gugu/core/shared/ui/avatarPalette.mjs'
import { createNotificationFaceSources, defaultGroupFaceSvg } from '../../../../apps/desktop/src/lib/chatNotificationFaces'
import { publishChatSummaries } from '../../../../apps/desktop/src/lib/chatSummariesBridge'

// jsdom draws no images: the bitmap stands for its own source here.
vi.mock('../../../../apps/desktop/src/lib/redrawImage', () => ({ redrawImage: async (src: string) => src }))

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

describe("a topic's notification face", () => {
  it('is its conversation\'s face with the #, not a group named after the topic', async () => {
    publishChatSummaries([
      { id: 'group-7', kind: 'group', name: 'Alpha', first_unread: null, calls: 0 },
      { id: 'topic-1', kind: 'topic', name: 'Release notes', source_chat_id: 'group-7', first_unread: null, calls: 0 },
    ])
    try {
      const face = await createNotificationFaceSources().groupFace({ id: 'topic-1', name: 'Release notes', avatar: null })
      const drawn = decodeURIComponent(face!)
      expect(drawn).toContain(`fill="${shades.light.background}"`)
      const source = decodeURIComponent(drawn.match(/<image href="([^"]+)"/)![1]!)
      expect(source).toContain(`stroke="${shades.light.groupStroke}"`)
      expect(source).toContain('>Al<')
    } finally {
      publishChatSummaries([])
    }
  })
})
