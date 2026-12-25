import { describe, expect, it, vi } from 'vitest'
import { createShellTabStore } from '../../../../apps/desktop/src/lib/shellTab'

describe('settings link return', () => {
  it('runs the callback once when the person backs out of the linked page', () => {
    const store = createShellTabStore('chats'), returned = vi.fn()
    store.linkSettings(returned)
    store.linkSettings()
    store.leaveSettingsLink()
    store.linkSettings()
    store.leaveSettingsLink()
    expect(returned).toHaveBeenCalledTimes(1)
  })
  it('drops the callback when the person chooses another tab instead', () => {
    const store = createShellTabStore('chats'), returned = vi.fn()
    store.linkSettings(returned)
    store.set('contacts')
    store.linkSettings()
    store.leaveSettingsLink()
    expect(returned).not.toHaveBeenCalled()
  })
})
