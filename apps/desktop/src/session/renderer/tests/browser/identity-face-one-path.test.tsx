// One identity, one face: every surface that draws a face — React rows, headers, bubbles and mentions (`<Avatar>`) and the
// image-only ones (delivery cards, App pages, notifications, the share poster) — draws the same one.
import { AVATAR_PALETTE, avatarColorIndex } from '@gugu/core/shared/ui/avatarPalette.mjs'
import { personAvatarColor } from '@gugu/core/shared/ui/personAvatar'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createSharePosterCanvas } from '@/components/sharePosterCanvas'
import { createNotificationFaceSources } from '@/lib/chatNotificationFaces'
import { Avatar, TopicMark } from '@/components/Avatar'
import { publishChatSummaries } from '@/lib/chatSummariesBridge'
import { installShellIdentityBridge, publishShellIdentity } from '@/lib/shellIdentity'
import { faceImageUrl, identityFace } from '@/lib/identityFace'
import { installIdentityDirectoryBridge, publishIdentityDirectory, readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge'
import { memberFace } from '@/lib/memberFaces'
import { announceRosterCells, bindRosters } from '@/lib/rosterChanges'
import { ChatBlockHead } from '@/components/chat/ChatBlockHead'
import { ChatSummaryAvatar } from '@renderer/features/chats/chat-tabs/chat-summary-avatar'
import { AutomationAgentAvatar } from '@renderer/features/automations/components/AutomationAgentAvatar'
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings'
import { senderAvatarUrl } from '@renderer/lib/chat/sender-avatar'
import { displayIdentity } from '../../../../../../../tests/support/testHarness'
import '@/styles/tokens.css'

// The record of a topic the reader has not joined, in place of the network read.
vi.mock('@/lib/readableTopic', async () => {
  const { replica } = await import('@/lib/replica')
  return {
    readableTopic: replica({
      name: 'readableTopicStandIn',
      scope: 'device',
      read: async (_owner: string, chatId: string) => chatId === 'topic-open' ? { id: chatId, kind: 'topic', source_chat_id: 'design' } : null,
    }),
  }
})

// A look address the retired assistant figure stored in the avatar field (agent-look/v1/<colour>.webp?rest=…).
const LOOK = 'https://example.supabase.co/storage/v1/object/public/avatars/agent-look/v1/mint.webp?rest=happy'
const people = [
  { id: 'agent-plain', type: 'agent' as const, avatar: null },
  { id: 'agent-with-look', type: 'agent' as const, avatar: LOOK },
  { id: 'agent-assistant', type: 'agent' as const, avatar: null },
  { id: 'human-plain', type: 'human' as const, avatar: null },
  { id: 'human-with-look', type: 'human' as const, avatar: LOOK },
]
const face = (id: string) => {
  const who = people.find((p) => p.id === id)!
  return faceImageUrl(identityFace({ id, avatar: who.avatar, type: who.type }), 'test', { name: id, theme: 'light' })
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  installIdentityDirectoryBridge()
  publishIdentityDirectory(Object.fromEntries(people.map((p) => [p.id, displayIdentity(p.id, { type: p.type, display_name: p.id, avatar: p.avatar })])), null)
  installShellIdentityBridge()
  publishShellIdentity({ ownerId: null, ownerName: 'U', ownerAvatar: null, retiredAssistant: { id: 'agent-assistant', display_name: 'assistant', avatar: null }, retiredAssistantState: 'found', retiredAssistantChatId: null } as never)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function drawn(node: React.ReactNode): Promise<HTMLImageElement | null> {
  await act(async () => root.render(node))
  return host.querySelector('img')
}

describe('an ordinary agent', () => {
  it('row, header, bubble (caller knows it is an agent): the same WebP as the image path, at 19px', async () => {
    const img = await drawn(<Avatar name="a" seed="agent-plain" isAgent size={19} />)
    expect(img?.dataset.face).toBe('agent')
    expect(img?.getAttribute('src')).toBe(face('agent-plain'))
  })

  it('mention and group tile (caller passes only the id): the directory says agent, same WebP', async () => {
    const img = await drawn(<Avatar name="a" seed="agent-plain" size={19} />)
    expect(img?.getAttribute('src')).toBe(face('agent-plain'))
  })

  it('a stored look address draws the WebP', async () => {
    const img = await drawn(<Avatar name="a" seed="agent-with-look" avatarUrl={LOOK} isAgent size={32} />)
    expect(host.querySelector('canvas')).toBeNull()
    expect(img?.getAttribute('src')).toBe(face('agent-with-look'))
    expect(face('agent-with-look')).toBe(faceImageUrl(identityFace({ id: 'agent-with-look', avatar: null, type: 'agent' }), 'test'))
  })

  it('delivery card, both address forms: the same string', () => {
    const bridge = readIdentityDirectoryBridge()!
    expect(senderAvatarUrl('user:agent-plain', bridge)).toBe(face('agent-plain'))
    expect(senderAvatarUrl('session:s1', bridge, () => 'agent-plain')).toBe(face('agent-plain'))
  })

  it('a schedule waits for its owner, uses the same face, and recovers from a broken picture', async () => {
    expect(await drawn(<AutomationAgentAvatar sessionId="scheduled" />)).toBeNull()
    await act(async () => sessionAgentBindings.note('scheduled', 'agent-plain'))
    const img = host.querySelector('img')!
    expect(img.getAttribute('src')).toBe(face('agent-plain'))
    expect(img.alt).toBe('')
    await act(async () => { img.dispatchEvent(new Event('error')) })
    expect(host.querySelector('[data-avatar-error]')?.getBoundingClientRect().width).toBe(16)
    await act(async () => sessionAgentBindings.note('scheduled', 'agent-assistant'))
    expect(host.querySelector('img')?.getAttribute('src')).toBe(face('agent-assistant'))
  })

  it.each(['agent-plain', 'human-plain'])('decodes %s for chat, App pages and OS notifications', async (id) => {
    const img = new Image()
    img.src = face(id)!
    await img.decode()
    expect([img.naturalWidth, img.naturalHeight]).toEqual([256, 256])
    const encoded = await memberFace(id, null)
    expect(encoded).toMatch(/^data:image\/webp;base64,/)
    const bitmap = new Image()
    bitmap.src = encoded!
    await bitmap.decode()
    expect([bitmap.naturalWidth, bitmap.naturalHeight]).toEqual([128, 128])
    const identity = readIdentityDirectoryBridge()!.getSnapshot()![id]!
    expect(await createNotificationFaceSources().userFace(identity)).toBe(encoded)
  })

  it('exports a share poster containing both default faces', async () => {
    const poster = await createSharePosterCanvas({
      title: 'Studio', subtitle: 'Members', qrDataUrl: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>',
      memberAvatarUrls: [face('human-plain'), face('agent-plain')],
    })
    expect(poster.toDataURL()).toMatch(/^data:image\/png;base64,/)
  })
})

describe('the assistant', () => {
  it('draws the WebP like any agent: nothing animates', async () => {
    const img = await drawn(<Avatar name="a" seed="agent-assistant" isAgent size={40} />)
    expect(host.querySelector('canvas')).toBeNull()
    expect(img?.dataset.face).toBe('agent')
    expect(img?.getAttribute('src')).toBe(face('agent-assistant'))
  })
})

it('uses the source group outline and initials for topics, following renames and custom pictures', async () => {
  await page.viewport(1280, 800) // the desktop face; a narrow web window is the phone
  const group = { id: 'design', kind: 'group', name: '设计工作室', first_unread: null, calls: 0 }
  publishChatSummaries([group])
  try {
    await drawn(<><Avatar name={group.name} seed={group.id} variant="group" /><TopicMark sourceId={group.id} size={40} /></>)
    const faces = host.querySelectorAll('[data-group-face]')
    expect(faces).toHaveLength(2)
    expect(faces[1]?.innerHTML).toBe(faces[0]?.innerHTML)
    const outline = faces[0]!.querySelector('path')!
    const shades = AVATAR_PALETTE[avatarColorIndex(group.id)]!.light
    expect(outline.getAttribute('stroke')).toBe(shades.groupStroke)
    expect(faces[0]!.querySelector('text')!.parentElement!.getAttribute('fill')).toBe(shades.groupText)
    expect(outline.getAttribute('fill')).toBe('#fff')
    expect(outline.getAttribute('stroke-width')).toBe('6.5')
    expect(host.querySelector('[data-topic-badge] path')!.getAttribute('fill')).toBe(shades.background)
    const corner = host.querySelector('[data-topic-badge]')!.getBoundingClientRect()
    const face = host.querySelector('[data-topic-face]')!.getBoundingClientRect()
    expect(corner.width).toBe(16)
    expect(corner.right).toBe(face.right + 3)
    expect(corner.bottom).toBe(face.bottom + 3)
    act(() => publishChatSummaries([{ ...group, name: 'Studio Design' }]))
    expect(host.querySelector('[data-topic-face] text')?.textContent).toBe('SD')
    act(() => publishChatSummaries([{ ...group, avatar: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' }]))
    expect(host.querySelector('[data-topic-face] img')?.getAttribute('data-face')).toBe('picture')
  } finally {
    act(() => publishChatSummaries([]))
  }
})

it("draws a topic's own chat id as its source's face, never as a group of its own", async () => {
  const group = { id: 'design', kind: 'group', name: '设计工作室', first_unread: null, calls: 0 }
  publishChatSummaries([group, { id: 'topic-1', kind: 'topic', name: '首页文案', source_chat_id: 'design', first_unread: null, calls: 0 }])
  try {
    await drawn(<Avatar name="首页文案" seed="topic-1" variant="group" size={40} />)
    expect(host.querySelector('[data-topic-face] text')?.textContent).toBe('设计')
    expect(host.querySelector('[data-topic-face] [data-group-face] path')!.getAttribute('stroke')).toBe(AVATAR_PALETTE[avatarColorIndex('design')]!.light.groupStroke)
    expect(host.querySelector('[data-topic-badge]')).not.toBeNull()
  } finally {
    act(() => publishChatSummaries([]))
  }
})

it("draws a topic the reader has not joined with its source's face in its tabs", async () => {
  publishChatSummaries([{ id: 'design', kind: 'group', name: '设计工作室', first_unread: null, calls: 0 }])
  const icon = document.body.appendChild(document.createElement('span'))
  const title = document.body.appendChild(document.createElement('span'))
  try {
    const open = { id: 'topic-open', kind: 'topic', name: '首页文案', source_chat_id: 'design' }
    await drawn(<ChatBlockHead host={{ icon, title }} chat={open as never} name={open.name} avatar={null} isAgent={false} />)
    // A tab-sized group face is a glyph, not initials: its outline says whose it is.
    const ring = (under: Element) => under.querySelector('[data-topic-face] [data-group-face] path')?.getAttribute('stroke')
    const stroke = AVATAR_PALETTE[avatarColorIndex('design')]!.light.groupStroke
    expect(ring(icon)).toBe(stroke)
    await drawn(<ChatSummaryAvatar chatId="topic-open" size={16} />)
    await vi.waitFor(() => expect(ring(host)).toBe(stroke))
  } finally {
    act(() => publishChatSummaries([]))
    icon.remove()
    title.remove()
  }
})

it("wears the peer's face for a topic of a 1:1, on the phone too", async () => {
  await page.viewport(1280, 800)
  publishChatSummaries([{ id: 'direct', kind: 'dm', peer_user_id: 'human-with-look', name: 'h', first_unread: null, calls: 0 }])
  try {
    await drawn(<TopicMark sourceId="direct" size={40} />)
    expect(host.querySelector('[data-topic-face] [data-face=human] rect')?.getAttribute('fill')).toBe(personAvatarColor('human-with-look', 'light'))
    await page.viewport(390, 844)
    await drawn(<TopicMark key="phone" sourceId="direct" size={40} />)
    expect(host.querySelector('[data-topic-face]')).not.toBeNull()
  } finally {
    act(() => publishChatSummaries([]))
    await page.viewport(1280, 800)
  }
})

it('draws the same group initials after a failed image and accepts a replacement URL', async () => {
  const group = (avatarUrl?: string) => <Avatar name="设计工作室" seed="design" variant="group" avatarUrl={avatarUrl} size={32} />
  await drawn(group())
  const label = () => host.querySelector('[data-group-face] text')?.textContent
  expect(label()).toBe('设计')
  const image = await drawn(group('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>'))
  await act(async () => { image!.dispatchEvent(new Event('error')) })
  expect(label()).toBe('设计')
  const replacement = await drawn(group('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="32"/>'))
  expect(replacement?.dataset.face).toBe('picture')
  expect(label()).toBeUndefined()
})

describe('a group without a picture', () => {
  const room = { id: 'room', kind: 'group', name: '研发群', first_unread: null, calls: 0 }
  const seats = (...ids: string[]) => ({ chat_id: 'room', v: 1, seats: ids.map(user_id => ({ user_id, role: null, type: 'human', listen_mode: null })) })
  const looked: string[][] = []
  const rosters = (held: () => ReturnType<typeof seats> | undefined) => bindRosters('me', {
    get: () => held(), read: async () => held() ?? null, failed: () => false, stop: () => undefined,
    look: (ids: readonly string[]) => { looked.push([...ids]); return () => undefined },
  } as never)
  const mosaic = () => host.querySelector('[data-group-face=members]')
  const group = <Avatar name="研发群" seed="room" variant="group" size={40} />
  afterEach(() => { act(() => publishChatSummaries([])); looked.length = 0 })

  it('shows its name until its members are known, then the four who joined first', async () => {
    const held: { seats?: ReturnType<typeof seats> } = {}
    publishChatSummaries([room])
    const stop = rosters(() => held.seats)
    await drawn(group)
    expect(host.querySelector('[data-group-face=name] text')?.textContent).toBe('研发')
    expect(looked).toEqual([['room']])
    held.seats = seats('human-plain', 'agent-plain', 'human-with-look', 'agent-with-look', 'agent-assistant')
    await act(async () => announceRosterCells('me', ['room']))
    expect([...mosaic()!.querySelectorAll('image')].map(image => image.getAttribute('href'))).toEqual([face('agent-plain'), face('agent-with-look')])
    expect([...mosaic()!.querySelectorAll('text')].map(text => text.textContent)).toEqual(['H', 'H'])
    expect(await createNotificationFaceSources().groupFace({ id: 'room', name: '研发群', avatar: null })).toMatch(/^data:image\/png;base64,/)
    stop()
  })

  it('keeps its name with one member, with someone not known yet, and where I have no seat', async () => {
    publishChatSummaries([room])
    for (const held of [seats('human-plain'), seats('human-plain', 'stranger')]) {
      const stop = rosters(() => held)
      await drawn(group)
      expect(mosaic()).toBeNull()
      stop()
    }
    const stop = rosters(() => seats('human-plain', 'agent-plain'))
    await drawn(group)
    expect(mosaic()).not.toBeNull()
    looked.length = 0
    await act(async () => publishChatSummaries([]))
    await drawn(<Avatar key="found" name="研发群" seed="room" variant="group" size={40} />)
    expect(mosaic()).toBeNull()
    expect(looked).toEqual([])
    stop()
  })
})

describe('a human', () => {
  const drawnName = () => {
    const shown = host.querySelector('[data-face=human]')!
    return { label: shown.querySelector('svg')!.getAttribute('aria-label'), text: shown.querySelector('text')!.textContent, color: shown.querySelector('rect')!.getAttribute('fill') }
  }

  it('default face: their own name on their colour on every path, whatever I call them', async () => {
    const color = personAvatarColor('human-plain', 'light')
    for (const isAgent of [false, undefined]) {
      expect(await drawn(<Avatar name="老王" seed="human-plain" isAgent={isAgent} size={32} />)).toBeNull()
      expect(drawnName()).toEqual({ label: '老王', text: 'HP', color })
    }
    await drawn(<Avatar name="老王" seed="human-plain" isAgent={false} size={19} />)
    expect(drawnName().text).toBe('H')
    expect(senderAvatarUrl('user:human-plain', readIdentityDirectoryBridge()!)).toBe(face('human-plain'))
  })

  it('a stored system look on a human gives way to their own default', async () => {
    expect(await drawn(<Avatar name="h" seed="human-with-look" avatarUrl={LOOK} isAgent={false} size={32} />)).toBeNull()
    expect(drawnName().color).toBe(personAvatarColor('human-with-look', 'light'))
    expect(face('human-with-look')).not.toBe(LOOK)
  })
})

it('a dirty sentinel avatar is the unavailable state on every path, never a stand-in face', async () => {
  await drawn(<Avatar name="x" seed="agent-plain" avatarUrl="undefined" isAgent size={32} />)
  expect(host.querySelector('[data-avatar-error]')).not.toBeNull()
  expect(faceImageUrl(identityFace({ id: 'agent-plain', avatar: 'undefined', type: 'agent' }), 'test')).toBeNull()
})
