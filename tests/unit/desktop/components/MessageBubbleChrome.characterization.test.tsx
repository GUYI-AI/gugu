// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemberProfileCardModel } from '../../../../apps/desktop/src/components/MemberProfileCard'
import { BubbleSender } from '../../../../apps/desktop/src/components/chat/MessageBubbleChrome'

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
    act(() => root.render(<BubbleSender member={{ ...agent, ownerUserId: 'me', ownerDisplayName: 'Alice' }} senderId={agent.id} />))
    const sender = host.querySelector('[data-message-who]')
    const name = sender?.querySelector('.msg-sender-name')
    expect(name?.textContent).toBe('Task agent')
    expect(sender?.querySelector('[data-message-agent-owner]')?.textContent).toBe('message.myAgentTag')
    expect(observation.observe).toHaveBeenCalledWith(sender)
    expect(observation.observe).toHaveBeenCalledWith(name)
    act(() => root.render(<BubbleSender member={{ ...agent, removedAt: '2026-08-01T00:00:00Z' }} senderId={agent.id} />))
    expect(host.querySelector('[data-message-agent-owner]')).toBeNull()
    expect(observation.unobserve).toHaveBeenCalledWith(sender)
    expect(observation.unobserve).toHaveBeenCalledWith(name)
  })

  it('shows a webhook label instead of the underlying member ownership', () => {
    act(() => root.render(<BubbleSender member={{ ...agent, ownerUserId: 'other', ownerDisplayName: 'Alice' }} senderId={agent.id} />))
    expect(host.querySelector('[data-message-agent-owner]')?.textContent).toBe('message.agentOwnerTag:Alice')
    act(() => root.render(<BubbleSender member={agent} senderId={agent.id} displayName="Build status" webhook={{ chatId: 'chat', id: 'hook' }} />))
    expect(host.textContent).toContain('Build status')
    expect(host.querySelector('[data-message-webhook-tag]')?.textContent).toBe('message.webhookTag')
    expect(host.querySelector('[data-message-agent-owner]')).toBeNull()
  })
})
