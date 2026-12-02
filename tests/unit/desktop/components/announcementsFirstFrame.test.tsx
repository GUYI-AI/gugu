// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GroupAnnouncement } from '@gugu/core/shared/types/chat'
import { createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

/**
 * Group announcements (open-flicker CH20): the first frame never says「暂无公告」before they are read, and an action
 * re-reads behind the list instead of swapping it for the loading line.
 */
const io = vi.hoisted(() => ({
  answer: null as null | Promise<unknown>,
  like: vi.fn(async (_announcementId: string, _liked: boolean) => {}),
  edit: vi.fn(async (_announcementId: string, _content: string) => {}),
}))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({
  chatService: {
    getAnnouncements: () => io.answer,
    setAnnouncementLike: io.like,
    editAnnouncement: io.edit,
  },
}))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readDisplayIdentities: async () => [] }))
const { AnnouncementDrawer } = await import('../../../../apps/desktop/src/components/chat/AnnouncementDrawer')

const announcement = { id: 'a-1', chatId: 'g-1', authorId: 'u-1', content: 'Release on Friday', pinned: false, likeCount: 0, likedByMe: false, createdAt: '2026-11-14T00:00:00Z', updatedAt: null } as unknown as GroupAnnouncement
const drawer = (chatId = 'g-1', isAdmin = false) => createNode(AnnouncementDrawer, { chatId, isAdmin, head: (title: unknown) => createNode('h2', null, title as never) })

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  io.like.mockClear()
  io.edit.mockClear()
})
afterEach(() => { harness.cleanup() })

describe('group announcements', () => {
  it('does not say there are none before they are read', async () => {
    io.answer = new Promise(() => {})
    await renderWithAppProviders(harness, drawer())
    expect(harness.container.textContent).not.toContain('暂无公告')
  })

  it('keeps the list while an action re-reads it', async () => {
    io.answer = Promise.resolve([announcement])
    await renderWithAppProviders(harness, drawer())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(harness.container.textContent).toContain('Release on Friday')
    io.answer = new Promise(() => {})
    const like = harness.container.querySelector<HTMLButtonElement>('[data-testid="announcement-like"]')
    expect(like).not.toBeNull()
    await act(async () => { like!.click(); await Promise.resolve() })
    expect(harness.container.textContent).toContain('Release on Friday')
  })

  it('shows a pending like in both readers and rolls it back if the write fails', async () => {
    const chatId = 'g-like'
    io.answer = Promise.resolve([{ ...announcement, chatId, likeCount: 2 }])
    let rejectLike: (error: Error) => void = () => {}
    io.like.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectLike = reject }))
    await renderWithAppProviders(harness, createNode('div', null, drawer(chatId), drawer(chatId)))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    const [like, mirror] = Array.from(harness.container.querySelectorAll<HTMLButtonElement>('[data-testid="announcement-like"]'))
    expect(like!.getAttribute('aria-pressed')).toBe('false')
    expect(mirror!.textContent).toBe('2')

    await act(async () => { like!.click() })
    expect(io.like).toHaveBeenCalledWith(announcement.id, true)
    expect(mirror!.getAttribute('aria-pressed')).toBe('true')
    expect(mirror!.textContent).toBe('3')

    await act(async () => { rejectLike(new Error('Like could not be saved')) })
    expect(harness.container.textContent).toContain('Like could not be saved')
    expect(mirror!.getAttribute('aria-pressed')).toBe('false')
    expect(mirror!.textContent).toBe('2')
  })

  it('keeps the draft in the inline editor after saving fails', async () => {
    const chatId = 'g-edit'
    io.answer = Promise.resolve([{ ...announcement, chatId }])
    io.edit.mockRejectedValueOnce(new Error('Edit could not be saved'))
    await renderWithAppProviders(harness, drawer(chatId, true))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    const edit = harness.container.querySelector<HTMLButtonElement>('button[aria-label="编辑"], button[aria-label="Edit"]')
    await act(async () => { edit!.click() })
    const draft = harness.container.querySelector<HTMLTextAreaElement>('[data-testid="announcement-edit-input"]')!
    expect(draft.value).toBe(announcement.content)
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(draft, '  Release on Monday  ')
      draft.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = harness.container.querySelector<HTMLButtonElement>('[data-testid="announcement-edit-save"]')!
    await act(async () => { save.click() })
    expect(io.edit).toHaveBeenCalledWith(announcement.id, 'Release on Monday')
    expect(harness.container.textContent).toContain('Edit could not be saved')
    expect(draft.value).toBe('  Release on Monday  ')
    expect(draft.disabled).toBe(false)
  })
})
