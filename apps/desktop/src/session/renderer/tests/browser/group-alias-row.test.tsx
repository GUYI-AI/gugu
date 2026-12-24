import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { GroupAliasRow } from '@/components/chat/GroupInfoRows'
import { updateDisplayAlias } from '@/lib/displayOverrides'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

const { setAlias } = vi.hoisted(() => ({ setAlias: vi.fn() }))
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => ({ 'profile.alias': 'Alias', 'profile.addAlias': 'Add' } as Record<string, string>)[key] ?? key }) }))
vi.mock('@/lib/userFacingError', () => ({ messageForUser: (error: unknown) => String(error) }))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: { id: 'viewer' } }) }))
vi.mock('@/store/chatContext', async (original) => ({ ...(await original<typeof import('@/store/chatContext')>()), useChatStore: () => ({ setAlias }) }))
vi.mock('@/lib/displayOverrides', () => ({ updateDisplayAlias: vi.fn() }))

// The group's private alias is a field row of its details, the same field as a person's or agent's card.
describe('group alias row', () => {
  let container: HTMLDivElement
  let root: Root
  const chat = (alias: string | null) => ({ id: 'g1', alias } as ChatItem)
  beforeEach(async () => {
    await page.viewport(720, 480)
    vi.mocked(updateDisplayAlias).mockReset().mockResolvedValue(undefined)
    setAlias.mockReset()
    container = document.createElement('div')
    container.style.width = '420px'
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    root.unmount()
    container.remove()
  })
  const input = () => page.getByTestId('group-alias-input')
  // A save from elsewhere arrives as its own committed update (flushSync), the way two remote saves do.
  const publish = (alias: string) => flushSync(() => root.render(<GroupAliasRow chat={chat(alias)} />))
  // The next save stays pending until the returned function rejects it.
  const pendingSave = () => {
    let reject!: (error: Error) => void
    vi.mocked(updateDisplayAlias).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    return () => reject(new Error('offline'))
  }

  it('on a phone, stays above the keyboard that shortens the page while it is typed in', async () => {
    container.style.cssText = 'width: 360px; height: 300px; overflow-y: auto'
    const show = (viewportHeight: number) => flushSync(() => root.render(
      <PhoneViewportContext.Provider value={{ viewportHeight, viewportOffsetTop: 0, inputFocused: false, keyboardVisible: null }}>
        <div style={{ height: 240 }} />
        <GroupAliasRow mobile chat={chat(null)} />
        <div style={{ height: 240 }} />
      </PhoneViewportContext.Provider>))
    show(700)
    const field = container.querySelector<HTMLInputElement>('[data-testid="group-alias-input"]')!
    field.focus({ preventScroll: true })
    // The keyboard: the page is shorter, and nothing has scrolled it.
    container.style.height = '150px'
    expect(field.getBoundingClientRect().top).toBeGreaterThan(container.getBoundingClientRect().bottom)
    show(400)
    await vi.waitFor(() => expect(field.getBoundingClientRect().bottom).toBeLessThanOrEqual(container.getBoundingClientRect().bottom))
  })

  it('saves on Enter, clears with an empty value, and restores on Esc', async () => {
    root.render(<GroupAliasRow chat={chat(null)} />)
    await expect.element(input()).toHaveAttribute('placeholder', 'Add')
    const row = container.querySelector<HTMLElement>('[data-testid="group-alias-row"]')!
    const field = container.querySelector<HTMLInputElement>('[data-testid="group-alias-input"]')!
    expect(field.getBoundingClientRect().right).toBeLessThanOrEqual(row.getBoundingClientRect().right + 0.5)

    await input().fill(' Ops ')
    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() => expect(updateDisplayAlias).toHaveBeenCalledExactlyOnceWith('viewer', { kind: 'group', id: 'g1' }, 'Ops'))
    expect(setAlias).toHaveBeenCalledWith({ chatId: 'g1' }, 'Ops')

    root.render(<GroupAliasRow chat={chat('Ops')} />)
    await expect.element(input()).toHaveValue('Ops')
    await input().fill('Other')
    await userEvent.keyboard('{Escape}')
    await expect.element(input()).toHaveValue('Ops')

    await input().fill('')
    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() => expect(updateDisplayAlias).toHaveBeenLastCalledWith('viewer', { kind: 'group', id: 'g1' }, ''))
    expect(setAlias).toHaveBeenLastCalledWith({ chatId: 'g1' }, null)
  })

  it('keeps a failed save in the box and marks it', async () => {
    vi.mocked(updateDisplayAlias).mockRejectedValue(new Error('offline'))
    root.render(<GroupAliasRow chat={chat(null)} />)
    await input().fill('Ops')
    await userEvent.keyboard('{Enter}')
    await expect.element(input()).toHaveAttribute('aria-invalid', 'true')
    await expect.element(input()).toHaveValue('Ops')
    expect(setAlias).not.toHaveBeenCalled()
  })

  it('follows a newer value while unedited, and keeps and saves an unsaved edit', async () => {
    root.render(<GroupAliasRow chat={chat('Saved')} />)
    await expect.element(input()).toHaveValue('Saved')
    root.render(<GroupAliasRow chat={chat('Remote')} />)
    await expect.element(input()).toHaveValue('Remote')

    await input().fill('Local draft')
    root.render(<GroupAliasRow chat={chat('Remote 2')} />)
    await expect.element(input()).toHaveValue('Local draft')
    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() => expect(updateDisplayAlias).toHaveBeenCalledExactlyOnceWith('viewer', { kind: 'group', id: 'g1' }, 'Local draft'))

    await input().fill('Other')
    await userEvent.keyboard('{Escape}')
    await expect.element(input()).toHaveValue('Remote 2')
  })

  it('follows a newer value after an edit was typed back to the saved one, and saves nothing on blur', async () => {
    root.render(<GroupAliasRow chat={chat('Saved')} />)
    await input().fill('Changed')
    await input().fill('Saved')
    root.render(<GroupAliasRow chat={chat('Remote')} />)
    await expect.element(input()).toHaveValue('Remote')
    await userEvent.keyboard('{Enter}')
    await expect.element(input()).toHaveValue('Remote')
    expect(updateDisplayAlias).not.toHaveBeenCalled()
  })

  it('follows newer values once one of them equals the unsaved text, and saves nothing on blur', async () => {
    root.render(<GroupAliasRow chat={chat('Saved')} />)
    await input().fill('Local')
    publish('Local')
    publish('Remote 2')
    await expect.element(input()).toHaveValue('Remote 2')
    await userEvent.keyboard('{Enter}')
    await expect.element(input()).toHaveValue('Remote 2')
    expect(updateDisplayAlias).not.toHaveBeenCalled()
  })

  it.each([
    ['after the field shows the newer value', true],
    ['in the same task as the newer value', false],
  ])('does not put a late failure on a newer value that replaced the attempted text (%s)', async (_label, waitForEcho) => {
    const rejectSave = pendingSave()
    root.render(<GroupAliasRow chat={chat('Saved')} />)
    await input().fill('Local')
    await userEvent.keyboard('{Enter}')
    await expect.element(input()).toBeDisabled()
    publish('Local')
    publish('Remote 2')
    if (waitForEcho) await expect.element(input()).toHaveValue('Remote 2')
    rejectSave()
    await expect.element(input()).toBeEnabled()
    await expect.element(input()).toHaveValue('Remote 2')
    expect(input().element().getAttribute('aria-invalid')).toBeNull()
    expect(input().element().getAttribute('title')).toBeNull()
  })

  it('keeps a failure on the attempted text when an unrelated newer value leaves it in place', async () => {
    const rejectSave = pendingSave()
    root.render(<GroupAliasRow chat={chat('Saved')} />)
    await input().fill('Local')
    await userEvent.keyboard('{Enter}')
    await expect.element(input()).toBeDisabled()
    publish('Remote')
    rejectSave()
    await expect.element(input()).toBeEnabled()
    await expect.element(input()).toHaveAttribute('aria-invalid', 'true')
    await expect.element(input()).toHaveValue('Local')
  })

  it('never paints a confirmed alias with its old failure when a newer value follows', async () => {
    const rejectSave = pendingSave()
    root.render(<GroupAliasRow chat={chat('Saved')} />)
    await input().fill(' Local ')
    await userEvent.keyboard('{Enter}')
    await expect.element(input()).toBeDisabled()
    rejectSave()
    await expect.element(input()).toHaveAttribute('aria-invalid', 'true')
    publish('Local')
    // flushSync commits the update and its layout effects before returning: this is the frame that gets painted.
    expect(input().element().getAttribute('aria-invalid')).toBeNull()
    publish('Remote 2')
    expect((input().element() as HTMLInputElement).value).toBe('Remote 2')
    expect(input().element().getAttribute('aria-invalid')).toBeNull()
    expect(input().element().getAttribute('title')).toBeNull()
  })

  it('clears the failure mark once the failed value is edited, without saving again', async () => {
    vi.mocked(updateDisplayAlias).mockRejectedValue(new Error('offline'))
    root.render(<GroupAliasRow chat={chat(null)} />)
    await input().fill('Pending')
    await userEvent.keyboard('{Enter}')
    await expect.element(input()).toHaveAttribute('aria-invalid', 'true')
    await input().fill('')
    await userEvent.keyboard('{Enter}')
    await expect.element(input()).not.toHaveAttribute('aria-invalid')
    expect(input().element().getAttribute('title')).toBeNull()
    expect(updateDisplayAlias).toHaveBeenCalledTimes(1)
  })
})
