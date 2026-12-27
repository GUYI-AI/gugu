// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemberProfileCardModel } from '../../../../apps/desktop/src/components/MemberProfileCard'
import { BubbleSender, BubbleTime } from '../../../../apps/desktop/src/components/chat/MessageBubbleChrome'
import { AVATAR_PALETTE, avatarColorIndex } from '@gugu/core/shared/ui/avatarPalette.mjs'

const observation = vi.hoisted(() => ({ observe: vi.fn(), unobserve: vi.fn() }))
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: { owner: string }) => values ? `${key}:${values.owner}` : key }),
}))
vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }))
vi.mock('../../../../apps/desktop/src/components/chat/MessageSenderContext', () => ({ useMessageSenderTarget: () => null }))
vi.mock('../../../../apps/desktop/src/lib/openMessageSender', () => ({ openMessageSender: vi.fn() }))
vi.mock('../../../../apps/desktop/src/components/chat/WebhookSenderCard', () => ({
  WebhookSenderName: ({ name }: { name: string }) => <span>{name}</span>,
}))

const agent: MemberProfileCardModel = {
  id: 'agent', displayName: 'Task agent', avatar: null, email: null, type: 'agent', role: 'member',
}

describe('message bubble sender ownership', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('ResizeObserver', class {
      observe = observation.observe
      unobserve = observation.unobserve
    })
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('tracks the label while the current owner has a discoverable agent', () => {
    act(() => root.render(<BubbleSender chatId="group-1" member={{ ...agent, ownerUserId: 'me', ownerDisplayName: 'Alice' }} senderId={agent.id} />))
    const sender = host.querySelector('[data-message-who]')
    const name = sender?.querySelector('.msg-sender-name')
    expect(name?.textContent).toBe('Task agent')
    expect(sender?.querySelector('[data-message-agent-owner]')?.textContent).toBe('message.myAgentTag')
    expect(observation.observe).toHaveBeenCalledWith(sender)
    expect(observation.observe).toHaveBeenCalledWith(name)
    act(() => root.render(<BubbleSender chatId="group-1" member={{ ...agent, removedAt: '2026-08-01T00:00:00Z' }} senderId={agent.id} />))
    expect(host.querySelector('[data-message-agent-owner]')).toBeNull()
    expect(observation.unobserve).toHaveBeenCalledWith(sender)
    expect(observation.unobserve).toHaveBeenCalledWith(name)
  })

  it('writes a phone sender name in the hue of that sender\'s own avatar', () => {
    act(() => root.render(<BubbleSender chatId="group-1" member={agent} senderId={agent.id} phoneChat />))
    const sender = host.querySelector<HTMLElement>('[data-message-who]')!
    expect(sender.style.getPropertyValue('--phone-member-ink')).toBe(AVATAR_PALETTE[avatarColorIndex(agent.id)]!.light.groupText)
  })

  it('keeps a name shown as my alias out of a selection, and leaves their own name selectable', () => {
    const member = { ...agent, ownerUserId: 'other', ownerDisplayName: 'Alice' }
    act(() => root.render(<BubbleSender chatId="group-1" member={member} senderId={agent.id} />))
    expect(host.querySelector('[data-private-name]')).toBeNull()
    act(() => root.render(<BubbleSender chatId="group-1" member={{ ...member, alias: 'My bot', ownerAlias: 'My boss' }} senderId={agent.id} />))
    expect(host.querySelector('.msg-sender-name[data-private-name]')?.textContent).toBe('My bot')
    expect(host.querySelector('[data-message-agent-owner][data-private-name]')).not.toBeNull()
  })

  it('collapses only the empty star slot of a bubbleless message on desktop, sent or received', () => {
    const css = readFileSync('apps/desktop/src/components/chat/messageBubbleChrome.css', 'utf8')
    const style = document.head.appendChild(document.createElement('style'))
    // Apply the actual top-level CSS rules. jsdom has no container query or pixel layout support.
    style.textContent = postcss.parse(css).nodes.filter(node => node.type === 'rule').join('\n')
    const slot = (mine: boolean, bubbleless: boolean, starred = false) => {
      act(() => root.render(<div data-message-bubbleless={bubbleless || undefined}>
        <BubbleTime iso="2026-12-11T00:00:00Z" isMine={mine} inline={false}
          star={<span className="msg-star-slot">{starred && <button className="gg-message-star" />}</span>} />
      </div>))
      return host.querySelector('.msg-star-slot')!
    }
    try {
      expect(getComputedStyle(slot(true, true)).display).toBe('none')
      const starred = slot(true, true, true)
      expect(getComputedStyle(starred).display).not.toBe('none')
      expect(starred.querySelector('button')).not.toBeNull()
      expect(getComputedStyle(slot(false, true)).display).toBe('none')
      expect(getComputedStyle(slot(true, false)).display).not.toBe('none')
      // A phone is marked on <html> (@@@phone-root), as the app does with its shell.
      document.documentElement.setAttribute('data-phone-root', '')
      expect(getComputedStyle(slot(false, false)).display).toBe('none')
    } finally { style.remove(); document.documentElement.removeAttribute('data-phone-root') }
  })

  it('shows a webhook label instead of the underlying member ownership', () => {
    act(() => root.render(<BubbleSender chatId="group-1" member={{ ...agent, ownerUserId: 'other', ownerDisplayName: 'Alice' }} senderId={agent.id} />))
    expect(host.querySelector('[data-message-agent-owner]')?.textContent).toBe('message.agentOwnerTag:Alice')
    act(() => root.render(<BubbleSender chatId="group-1" member={agent} senderId={agent.id} displayName="Build status" webhook={{ chatId: 'chat', id: 'hook' }} />))
    expect(host.textContent).toContain('Build status')
    expect(host.querySelector('[data-message-webhook-tag]')?.textContent).toBe('message.webhookTag')
    expect(host.querySelector('[data-message-agent-owner]')).toBeNull()
  })
})
