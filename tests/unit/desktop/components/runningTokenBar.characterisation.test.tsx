// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunningTokenBar, type RunningToken } from '@/components/RunningTokenBar'
import '@/i18n/registerAgentsCatalog'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const fixture = vi.hoisted(() => ({ readSession: vi.fn() }))

vi.mock('@/components/Avatar', () => ({ Avatar: () => <span /> }))
vi.mock('@/platform', () => ({ platform: { kind: 'web' } }))
vi.mock('@/lib/avatarIdentity', () => ({ useAvatarIdentity: () => undefined }))
vi.mock('@/hooks/useShownAgentName', () => ({ useShownAgentName: ({ name }: { name: string }) => name }))
vi.mock('@/hooks/useRowFit', () => ({ useRowFit: () => 2 }))
vi.mock('@/components/ui/RowHoverCard', () => ({
  RowHoverCard: ({ children }: { children?: ReactNode }) => <section data-testid="token-preview">{children}</section>,
}))
vi.mock('@/components/MessagePreviewCard', () => ({
  MessagePreviewCard: ({ onOpenSession }: { onOpenSession?: () => void }) =>
    onOpenSession ? <button onClick={onOpenSession}>Open fixture session</button> : <span>Fixture preview</span>,
}))
vi.mock('@/components/session-watch/useAgentSessionRow', () => ({
  useAgentSessionEntry: (id: string | null) => {
    fixture.readSession(id)
    return id === 'mine' ? { projectId: 'fixture-project', sessionId: 'fixture-session' } : undefined
  },
}))
const token = (id: string, mine: boolean): RunningToken => ({
  id, name: id, mine, avatarUrl: null, avatarSeed: id, stateKey: 'running', toolCount: 1, lastActiveAt: null,
})

describe('running token interactions', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    fixture.readSession.mockClear()
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
  })

  function pill(id: string): HTMLButtonElement {
    const button = container.querySelector<HTMLButtonElement>(`[data-message-preview-trigger="${id}"]`)
    if (!button) throw new Error(`Missing running token ${id}`)
    return button
  }

  const preview = () => container.querySelector('[data-testid="token-preview"]')

  function focusAsKeyboard(button: HTMLButtonElement) {
    const originalMatch = button.matches.bind(button)
    vi.spyOn(button, 'matches').mockImplementation(selector => selector === ':focus-visible' || originalMatch(selector))
    button.focus()
  }

  it('opens the own session from keyboard preview and keeps token clicks separate', async () => {
    const open = vi.fn()
    const click = vi.fn()
    await act(async () => {
      root.render(<RunningTokenBar tokens={[token('mine', true), token('theirs', false)]} previewChatId="fixture-chat"
        onTokenClick={click} onTokenOpen={open} />)
    })

    await act(async () => { focusAsKeyboard(pill('theirs')) })
    expect(preview()?.textContent).toBe('Fixture preview')
    expect(preview()?.querySelector('button')).toBeNull()
    expect(fixture.readSession).toHaveBeenCalledWith(null)

    await act(async () => { focusAsKeyboard(pill('mine')) })
    const openButton = preview()?.querySelector('button')
    expect(openButton?.textContent).toBe('Open fixture session')
    await act(async () => { openButton?.click() })
    expect(open).toHaveBeenCalledWith(expect.objectContaining({
      id: 'mine', type: 'agent', session: { projectId: 'fixture-project', sessionId: 'fixture-session' },
    }))
    expect(preview()).toBeNull()
    expect(click).not.toHaveBeenCalled()

    await act(async () => { pill('mine').click() })
    expect(click).toHaveBeenCalledExactlyOnceWith('mine')
  })

  it('keeps keyboard preview disabled without a chat while leaving the token clickable', async () => {
    const click = vi.fn()
    await act(async () => {
      root.render(<RunningTokenBar tokens={[token('mine', true)]} previewChatId={null} onTokenClick={click} />)
    })

    await act(async () => { focusAsKeyboard(pill('mine')) })
    expect(preview()).toBeNull()
    await act(async () => { pill('mine').click() })
    expect(click).toHaveBeenCalledExactlyOnceWith('mine')
  })
})
