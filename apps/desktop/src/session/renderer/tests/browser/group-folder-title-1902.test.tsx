import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { GroupNameRow } from '@/components/chat/GroupNameRow'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => ({ 'contextMenu.setAlias': 'Set alias', 'group.editName': 'Edit group name', 'group.namePlaceholder': 'Group name' } as Record<string, string>)[key] ?? key }) }))
vi.mock('@/hooks/useMobileShell', () => ({ readMobileShell: () => false, useMobileShell: () => false }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ error: vi.fn() }) }))
vi.mock('@/lib/userFacingError', () => ({ messageForUser: (error: unknown) => String(error) }))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('@/store/chatContext', () => ({ useChatStore: () => ({ patchChat: vi.fn() }) }))
vi.mock('@/lib/displayOverrides', () => ({ updateDisplayAlias: vi.fn() }))
vi.mock('@/components/chat/use-chat-commands', async () => ({ GroupRenameContext: (await import('react')).createContext(null) }))

// Exercise the real row in Chromium: clipping a wrapper hides the pencil, while an
// unconstrained nested flex item paints the name underneath its neighbours.
describe('group folder title fits beside its actions (#1902)', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(async () => {
    await page.viewport(720, 480)
    document.documentElement.dataset.theme = 'light'
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    root.unmount()
    container.remove()
    delete document.documentElement.dataset.theme
  })

  it.each([180, 240, 440])('keeps the long name on one line and both actions inside %spx', async (width) => {
    container.style.width = `${width}px`
    const name = 'lane-beta013-b-12010800-long-group-name-for-the-folder-header'
    root.render(<GroupNameRow card chat={{ id: 'fixture', alias: null } as ChatItem} name={name} canEdit onCommit={async () => {}} />)
    await expect.element(page.getByTestId('group-name-edit')).toBeVisible()
    const text = container.querySelector<HTMLSpanElement>('[data-testid="group-name-display"] span')!
    const pencil = container.querySelector<HTMLElement>('[data-testid="group-name-edit"]')!
    const alias = container.querySelector<HTMLElement>('[data-testid="group-set-alias"]')!
    const bounds = container.getBoundingClientRect()
    const titleRect = text.getBoundingClientRect()
    const editRect = pencil.getBoundingClientRect()
    const aliasRect = alias.getBoundingClientRect()
    expect(getComputedStyle(text).textOverflow).toBe('ellipsis')
    expect(getComputedStyle(text).whiteSpace).toBe('nowrap')
    expect(text.scrollWidth).toBeGreaterThan(text.clientWidth)
    expect(titleRect.right).toBeLessThanOrEqual(editRect.left)
    expect(editRect.right).toBeLessThanOrEqual(aliasRect.left)
    expect(aliasRect.right).toBeLessThanOrEqual(bounds.right + 0.5)
    expect(editRect.width).toBeGreaterThan(0)
    expect(alias.clientWidth).toBe(alias.scrollWidth)
  })

  it('shows a short name without truncating it and preserves inline rename', async () => {
    container.style.width = '240px'
    const onCommit = vi.fn().mockResolvedValue(undefined)
    root.render(<GroupNameRow card chat={{ id: 'fixture', alias: null } as ChatItem} name="Review" canEdit onCommit={onCommit} />)
    await expect.element(page.getByTestId('group-name-edit')).toBeVisible()
    const text = container.querySelector<HTMLSpanElement>('[data-testid="group-name-display"] span')!
    expect(text.scrollWidth).toBe(text.clientWidth)
    await page.getByTestId('group-name-edit').click()
    await page.getByPlaceholder('Group name').fill('Renamed')
    await userEvent.keyboard('{Enter}')
    await vi.waitFor(() => expect(onCommit).toHaveBeenCalledExactlyOnceWith('Renamed'))
  })
})
