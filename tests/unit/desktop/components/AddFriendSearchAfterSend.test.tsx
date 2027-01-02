// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, useState, type ReactNode } from 'react'
import { AddFriendSearch } from '../../../../apps/desktop/src/components/AddFriendSearch'
import { HumanDmFriendshipNotice } from '../../../../apps/desktop/src/components/chat/HumanDmFriendshipNotice'
import { i18n } from '../../../../apps/desktop/src/i18n'
import { contactsService } from '../../../../apps/desktop/src/lib/contacts'
import { chatService } from '../../../../apps/desktop/src/lib/chat'
import { edition } from '@gugu/edition/renderer'
import type { DirectoryMembers } from '@gugu/edition-api/contract/renderer'
import { queryClient } from '../../../../apps/desktop/src/lib/replica'
import { resourceUsage } from '../../../../apps/desktop/src/lib/usage/resources'
import { ContactsContext, useContactsStore } from '../../../../apps/desktop/src/store/contactsContext'
import { clickElement, contact, createNode, createReactHarness, displayIdentity, renderWithAppProviders, typeInto, waitForCondition } from '../../../support/testHarness'

vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => ({
  ...await original<object>(),
  openedImRepository: async () => ({ putIdentities: async () => undefined }),
}))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

// The real store reloads pending requests after a send; this wrapper does the same, so the row reads sentRequests.
let acceptSent: () => void = () => {}
function PendingRequests({ children }: { children: ReactNode }) {
  const outer = useContactsStore()
  const [sentTo, setSentTo] = useState<string[]>([])
  acceptSent = () => setSentTo([])
  const sendRequest = async (userId: string) => { setSentTo((ids) => [...ids, userId]) }
  const sentRequests = sentTo.map((receiver_id) => ({ receiver_id })) as unknown as typeof outer.sentRequests
  return <ContactsContext.Provider value={{ ...outer, sentRequests, sendRequest }}>{children}</ContactsContext.Provider>
}

const submit = (input: HTMLInputElement) => act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })

it('uses the same Add contact label in an English direct chat', async () => {
  const previous = i18n.language
  try {
    await i18n.changeLanguage('en-US')
    const sendRequest = vi.fn(async () => {})
    await renderWithAppProviders(harness, <HumanDmFriendshipNotice chatId="dm" kind="dm" currentUserId="user-1" peer={displayIdentity('bob')} />, {
      contacts: { contacts: [], sentRequests: [], sendRequest },
    })
    const button = harness.container.querySelector('button')!
    // The hidden copy only holds the label's width; the visible one is the last.
    expect(button.querySelector('span > span:last-child')!.textContent).toBe('Add contact')
    await clickElement(button)
    await clickElement(document.querySelector<HTMLElement>('[data-testid="friend-request-send"]')!)
    expect(sendRequest).toHaveBeenCalledExactlyOnceWith('bob', '')
  } finally { await act(async () => { await i18n.changeLanguage(previous) }) }
})

// 发出好友申请后:这一行留在原地,按钮变成「已发送申请」,下面说清对方在哪里看到 —— ❌ 不清空、不离开这一页
// (owner 11-22:发完整页变空只剩一个 toast,是「打击积极性」的那一下)。附言在行内展开,不再弹 Dialog。
describe('AddFriendSearch after a request is sent', () => {
  it('shows the real default name in fresh lookup results', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-11-02T08:00:00.000Z')
    vi.spyOn(contactsService, 'searchUsers').mockResolvedValue([contact({ id: 'fresh', display_name: 'Codex 5', created_at: '2026-11-02T08:00:00.000Z' })])
    await renderWithAppProviders(harness, createNode(AddFriendSearch, { onBack: vi.fn() }), {
      contacts: { contacts: [], sentRequests: [] },
    })
    const input = harness.container.querySelector('input')!
    await typeInto(input, 'Codex 5')
    await submit(input)
    await waitForCondition(() => harness.container.querySelector('.gg-row') !== null, 'no result row')
    expect(harness.container.querySelector('.gg-row')?.textContent).toContain('Codex 5')
    expect(harness.container.querySelector('.gg-row')?.textContent).not.toContain('正在生成名称…')
  })

  it('lists people only, even when the server still returns an agent', async () => {
    vi.spyOn(contactsService, 'searchUsers').mockResolvedValue([contact({ id: 'bot', display_name: 'Bob agent', type: 'agent' }), contact({ id: 'bob', display_name: 'Bob' })])
    await renderWithAppProviders(harness, createNode(AddFriendSearch, {}), { contacts: { contacts: [], sentRequests: [] } })
    const input = harness.container.querySelector('input')!
    await typeInto(input, 'Bob')
    await submit(input)
    await waitForCondition(() => harness.container.querySelector('.gg-row') !== null, 'no result row')
    expect([...harness.container.querySelectorAll('[data-testid="friend-search-result"]')].map((row) => row.getAttribute('data-user-id'))).toEqual(['bob'])
  })

  it('keeps the row where it was, marks it sent, and stays on the page', async () => {
    vi.spyOn(contactsService, 'searchUsers').mockResolvedValue([contact({ id: 'bob', display_name: 'Bob' })])
    const onBack = vi.fn()
    await renderWithAppProviders(harness, <PendingRequests><AddFriendSearch onBack={onBack} /></PendingRequests>, {
      contacts: { contacts: [], sentRequests: [] },
    })

    const input = harness.container.querySelector('input') as HTMLInputElement
    await typeInto(input, 'Bob')
    await submit(input)
    await waitForCondition(() => harness.container.querySelector('[data-testid="friend-search-add"]') !== null, 'no result row')
    await clickElement(harness.container.querySelector('[data-testid="friend-search-add"]')!)
    const note = harness.container.querySelector('[data-testid="friend-request-note"] textarea') as HTMLTextAreaElement
    expect(note).not.toBeNull()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    await clickElement(harness.container.querySelector('[data-testid="friend-request-send"]')!)

    await waitForCondition(() => harness.container.querySelector('[data-testid="friend-search-again"]') !== null, 'no next step after sending')
    expect(harness.container.querySelector('[data-testid="friend-search-sent"]')).not.toBeNull()
    expect(onBack).not.toHaveBeenCalled()
    expect(input.value).toBe('Bob')
    expect(harness.container.querySelector('[data-testid="friend-search-result"]')?.textContent).toContain('Bob')
    expect(harness.container.querySelector('[data-testid="friend-request-note"]')).toBeNull()

    await clickElement(harness.container.querySelector('[data-testid="friend-search-again"]')!)
    expect(input.value).toBe('')
    expect(harness.container.querySelector('[data-testid="friend-search-result"]')).toBeNull()
  })

  // Accepting removes the pending request and adds the friend; the row then says only that they are connected.
  it('drops the request hint once the request is accepted', async () => {
    vi.spyOn(contactsService, 'searchUsers').mockResolvedValue([contact({ id: 'bob', display_name: 'Bob' })])
    await renderWithAppProviders(harness, <PendingRequests><AddFriendSearch /></PendingRequests>, {
      auth: { id: 'me' },
      contacts: { contacts: [], sentRequests: [] },
    })
    const input = harness.container.querySelector('input') as HTMLInputElement
    await typeInto(input, 'Bob')
    await submit(input)
    await waitForCondition(() => harness.container.querySelector('[data-testid="friend-search-add"]') !== null, 'no result row')
    await clickElement(harness.container.querySelector('[data-testid="friend-search-add"]')!)
    await clickElement(harness.container.querySelector('[data-testid="friend-request-send"]')!)
    await waitForCondition(() => harness.container.querySelector('[data-testid="friend-search-again"]') !== null, 'no request hint after sending')

    await act(async () => {
      acceptSent()
      queryClient.setQueryData(['friendIds', 'me'], ['bob'])
    })
    await waitForCondition(() => harness.container.querySelector('[data-testid="friend-search-sent"]') === null, 'row still marked sent after accept')
    expect(harness.container.querySelector('[data-testid="friend-search-again"]')).toBeNull()
    expect(harness.container.querySelector('[data-testid="friend-search-result"]')?.textContent).toContain('Bob')
  })

  it('blocks every new friendship after a refusal until a fresh reading shows room', async () => {
    const message = '好友已到上限（17/17）。先删除不常联系的再添加。'
    const sendRequest = vi.fn(async () => { throw new Error(message) })
    vi.spyOn(contactsService, 'searchUsers').mockResolvedValue(['Lin', 'Lina', 'Linda'].map(name => contact({ id: name, display_name: name })))
    await renderWithAppProviders(harness, <AddFriendSearch />, { contacts: { contacts: [], sentRequests: [], sendRequest } })
    const input = harness.container.querySelector('input')!
    const add = () => [...harness.container.querySelectorAll<HTMLButtonElement>('[data-testid="friend-search-add"]')]
    await typeInto(input, 'Lin')
    await submit(input)
    await waitForCondition(() => add().length === 3, 'missing search results')
    await clickElement(add()[0]!)
    await clickElement(harness.container.querySelector('[data-testid="friend-request-send"]')!)
    await waitForCondition(() => !!harness.container.querySelector('[data-testid="friend-capacity"]'), 'missing refusal')
    expect(harness.container.querySelector('[data-testid="friend-capacity"]')?.textContent).toBe(message)
    expect(add().map(button => button.disabled)).toEqual([true, true])
    expect(harness.container.querySelector<HTMLButtonElement>('[data-testid="friend-request-send"]')?.disabled).toBe(true)
    const note = harness.container.querySelector('textarea')!
    await act(async () => { note.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    await submit(input)
    expect(add().map(button => button.disabled)).toEqual([true, true, true])
    expect(sendRequest).toHaveBeenCalledTimes(1)
    await act(async () => resourceUsage.set([null, 'all', true, ['friends']], {
      group_id: null, evaluated_at: '2033-02-03T12:00:00Z', expires_at: null,
      items: [{ key: 'friends', label: 'Friends', used: 16, limit: 17, unit: 'count', reserved: 0, shared: false,
        observe_only: false, overage: 0, resets_at: null, warning: false, message: null }],
    }))
    await waitForCondition(() => add().length === 3 && add().every(button => !button.disabled), 'still blocked after removal')
  })

  it('marks only the person whose friend list is full', async () => {
    const message = '对方好友已到上限，暂时无法添加。'
    const sendRequest = vi.fn(async () => { throw new Error(message) })
    vi.spyOn(contactsService, 'searchUsers').mockResolvedValue(['Lin', 'Lina', 'Linda'].map(name => contact({ id: name, display_name: name })))
    await renderWithAppProviders(harness, <AddFriendSearch />, { contacts: { contacts: [], sentRequests: [], sendRequest } })
    const input = harness.container.querySelector('input')!
    const add = () => [...harness.container.querySelectorAll<HTMLButtonElement>('[data-testid="friend-search-add"]')]
    await typeInto(input, 'Lin')
    await submit(input)
    await waitForCondition(() => add().length === 3, 'missing search results')
    await clickElement(add()[0]!)
    await clickElement(harness.container.querySelector('[data-testid="friend-request-send"]')!)
    await waitForCondition(() => !!harness.container.querySelector('[data-testid="friend-request-refused"]'), 'missing refusal')
    expect(harness.container.querySelector('[data-testid="friend-search-result"][data-user-id="Lin"]')?.textContent).toContain(message)
    expect(add().map(button => button.disabled)).toEqual([true, false, false])
    expect(harness.container.querySelector('[data-testid="friend-capacity"]')).toBeNull()
    expect(harness.container.querySelector('[data-testid="friend-request-note"]')).toBeNull()
    // They may have made room since: searching again offers the request again.
    await typeInto(input, '')
    await typeInto(input, 'Lin')
    await submit(input)
    await waitForCondition(() => add().length === 3 && add().every(button => !button.disabled), 'still blocked after searching again')
    expect(harness.container.querySelector('[data-testid="friend-request-refused"]')).toBeNull()
  })

  it('says a failed send in the row and keeps the note for a retry', async () => {
    const sendRequest = vi.fn(async () => { throw new Error('network down') })
    vi.spyOn(contactsService, 'searchUsers').mockResolvedValue([contact({ id: 'bob', display_name: 'Bob' })])
    await renderWithAppProviders(harness, createNode(AddFriendSearch, {}), {
      contacts: { contacts: [], sentRequests: [], sendRequest },
    })
    const input = harness.container.querySelector('input') as HTMLInputElement
    await typeInto(input, 'Bob')
    await submit(input)
    await waitForCondition(() => harness.container.querySelector('[data-testid="friend-search-add"]') !== null, 'no result row')
    await clickElement(harness.container.querySelector('[data-testid="friend-search-add"]')!)
    const note = harness.container.querySelector('[data-testid="friend-request-note"] textarea') as HTMLTextAreaElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set?.call(note, 'hello')
      note.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await clickElement(harness.container.querySelector('[data-testid="friend-request-send"]')!)
    await waitForCondition(() => harness.container.querySelector('[data-testid="friend-request-failed"]') !== null, 'failure not said in the row')
    expect(harness.container.querySelector('[data-testid="friend-request-failed"]')?.textContent).toContain('network down')
    expect((harness.container.querySelector('[data-testid="friend-request-note"] textarea') as HTMLTextAreaElement).value).toBe('hello')
  })
})

// Someone in the account's organization directory needs no request: the row marks them and messages them.
describe('AddFriendSearch finding a colleague', () => {
  const directory = (value: { people: { id: string }[]; section: { title: string; count: number | undefined } | null }) =>
    vi.spyOn(edition.directory, 'useMembers').mockReturnValue({ ...value, notice: null } as unknown as DirectoryMembers)
  const row = (id: string) => harness.container.querySelector<HTMLElement>(`[data-testid="friend-search-result"][data-user-id="${id}"]`)
  const searchBoth = async (onBack = vi.fn()) => {
    vi.spyOn(contactsService, 'searchUsers').mockResolvedValue([contact({ id: 'ann', display_name: 'Ann' }), contact({ id: 'bob', display_name: 'Bob' })])
    await renderWithAppProviders(harness, createNode(AddFriendSearch, { onBack }), { auth: { id: 'me' }, contacts: { contacts: [], sentRequests: [] } })
    const input = harness.container.querySelector('input') as HTMLInputElement
    await typeInto(input, 'an address')
    await submit(input)
    await waitForCondition(() => row('bob') !== null, 'no result rows')
    return input
  }
  const openedChats = () => {
    const asked: unknown[] = []
    const take = (event: Event) => {
      const detail = (event as CustomEvent<{ target: unknown; resolve: () => void }>).detail
      event.preventDefault()
      asked.push(detail.target)
      detail.resolve()
    }
    window.addEventListener('gugu:open-link-target', take)
    return { asked, stop: () => window.removeEventListener('gugu:open-link-target', take) }
  }

  it.each(['the button', 'Enter'])('marks them and opens the chat from %s, offering everyone else a request', async (how) => {
    directory({ people: [{ id: 'ann' }], section: { title: 'Org', count: 1 } })
    const getOrCreateDM = vi.spyOn(chatService, 'getOrCreateDM').mockResolvedValue('dm-ann')
    const chats = openedChats(), onBack = vi.fn()
    try {
      const input = await searchBoth(onBack)
      expect(row('ann')!.querySelector('[data-organization-tag]')?.textContent).toBe('同事')
      expect(row('ann')!.querySelector('[data-testid="friend-search-add"]')).toBeNull()
      expect(row('bob')!.querySelector('[data-organization-tag]')).toBeNull()
      expect(row('bob')!.querySelector('[data-testid="friend-search-add"]')).not.toBeNull()
      if (how === 'Enter') await submit(input)
      else await clickElement(row('ann')!.querySelector<HTMLElement>('[data-testid="friend-search-message"]')!)
      await waitForCondition(() => chats.asked.length === 1, 'no chat opened')
      expect(getOrCreateDM).toHaveBeenCalledExactlyOnceWith('me', 'ann')
      expect(chats.asked).toEqual([{ kind: 'chat', chatId: 'dm-ann' }])
      expect(onBack).toHaveBeenCalledTimes(1)
      expect(harness.container.querySelector('[data-testid="friend-request-note"]')).toBeNull()
    } finally { chats.stop() }
  })

  it('offers no request while the directory is unread', async () => {
    directory({ people: [], section: { title: 'Org', count: undefined } })
    await searchBoth()
    expect(harness.container.querySelector('[data-testid="friend-search-add"]')).toBeNull()
    expect(harness.container.querySelector('[data-testid="friend-search-message"]')).toBeNull()
  })
})

describe('AddFriendSearch given a group invite link', () => {
  it('opens the group\'s join confirm, as a scan does, instead of searching for it', async () => {
    const { createGroupInviteQrPayload, createGuguQrUrl } = await import('@gugu/core/shared/qrPayload')
    const searchUsers = vi.spyOn(contactsService, 'searchUsers').mockResolvedValue([])
    const asked: unknown[] = []
    const take = (event: Event) => {
      const detail = (event as CustomEvent<{ target: unknown; resolve: () => void }>).detail
      event.preventDefault()
      asked.push(detail.target)
      detail.resolve()
    }
    window.addEventListener('gugu:open-link-target', take)
    try {
      const onBack = vi.fn()
      await renderWithAppProviders(harness, createNode(AddFriendSearch, { onBack }), { contacts: { contacts: [], sentRequests: [] } })
      const input = harness.container.querySelector('input')!
      const token = '0123456789abcdef0123456789abcdef'
      await typeInto(input, createGuguQrUrl(createGroupInviteQrPayload(200123, token)))
      await submit(input)
      expect(asked).toEqual([{ kind: 'share', route: { nav: 'group_join', publicId: 200123, joinToken: token } }])
      expect(onBack).toHaveBeenCalledTimes(1)
      expect(input.value).toBe('')
      expect(searchUsers).not.toHaveBeenCalled()
    } finally { window.removeEventListener('gugu:open-link-target', take) }
  })
})
