import { describe, expect, it, vi } from 'vitest'
import { createShellTabStore } from '../../../../apps/desktop/src/lib/shellTab'

describe('settings link return', () => {
  it('runs the callback once when the person backs out of the linked page', () => {
    const store = createShellTabStore('chats'), returned = vi.fn()
    store.linkPage('settings', returned)
    store.linkPage('settings')
    store.leaveLink()
    store.linkPage('settings')
    store.leaveLink()
    expect(returned).toHaveBeenCalledTimes(1)
  })
  it('drops the callback when the person chooses another tab instead', () => {
    const store = createShellTabStore('chats'), returned = vi.fn()
    store.linkPage('settings', returned)
    store.set('contacts')
    store.linkPage('settings')
    store.leaveLink()
    expect(returned).not.toHaveBeenCalled()
  })
})

describe('a link to a page of another root tab', () => {
  const open = () => {
    let active = 'a'
    const store = createShellTabStore('chats', { activeId: () => active, listed: () => true, subscribe: () => () => {} })
    store.openChat('chats', null)
    active = 'b'
    store.openChat('chats', 'a')
    return store
  }
  it('returns to the conversation it was followed from, with what was under it', () => {
    const store = open()
    store.linkPage('team')
    expect([store.get(), store.chatShown()]).toEqual(['team', false])
    store.leaveLink()
    expect([store.get(), store.chatShown()]).toEqual(['chats', true])
    expect(store.popChat()).toEqual({ chatId: 'a' })
  })
  it('is dropped when the person chooses another tab, so nothing jumps back to the conversation', () => {
    const store = open()
    store.linkPage('team')
    store.set('contacts')
    store.leaveLink()
    expect([store.get(), store.chatShown()]).toEqual(['contacts', false])
  })
})
