// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useUnreadLocatorNavigation } from '@/hooks/useUnreadLocatorNavigation'
import type { UnreadMessageRevealRequest } from '@/lib/chatUnreadLocator'
import { UI_EVENTS } from '@/lib/uiEvents'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const revealMessage = vi.fn(async (_messageId: string) => {})
const setFlashMessageId = vi.fn()
const onNavigate = vi.fn()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

function Surface({ activeChatId, enabled, navigationTarget }: { activeChatId: string; enabled: boolean; navigationTarget: boolean }) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useUnreadLocatorNavigation({ activeChatId, enabled, navigationTarget,
    onNavigate, scrollerRef, revealMessage, setFlashMessageId, flashTimerRef })
  return <div ref={scrollerRef} data-pending={String(pending)} />
}

async function mount({ activeChatId = 'chat-a', enabled = true, navigationTarget = true } = {}) {
  await act(async () => root.render(<Surface activeChatId={activeChatId} enabled={enabled} navigationTarget={navigationTarget} />))
}

function request(token: string, extra: Partial<UnreadMessageRevealRequest> = {}) {
  return { token, chatId: 'chat-a', messageId: token, messageSeq: 1, confirm: vi.fn(), reject: vi.fn(), ...extra }
}

async function dispatch(detail: Partial<UnreadMessageRevealRequest>) {
  await act(async () => {
    window.dispatchEvent(new CustomEvent(UI_EVENTS.openUnreadMessage, { detail }))
  })
}

it('ignores the default viewport on secondary surfaces and accepts only its own explicit viewport', async () => {
  await mount({ navigationTarget: false })
  await dispatch(request('primary'))
  await dispatch(request('other', { viewport: host }))
  expect(onNavigate).not.toHaveBeenCalled()
  expect(revealMessage).not.toHaveBeenCalled()
  const own = request('own', { viewport: host.firstElementChild as HTMLElement })
  await dispatch(own)
  expect(onNavigate).toHaveBeenCalledOnce()
  expect(revealMessage).toHaveBeenCalledWith('own', undefined)
  expect(own.reject).toHaveBeenCalledWith(expect.objectContaining({ message: 'Unread locator own is not visible in chat-a' }))
  expect(own.confirm).not.toHaveBeenCalled()
  expect(setFlashMessageId).not.toHaveBeenCalled()
})

it('rejects a replaced request while disabled and starts only the replacement after enabling', async () => {
  await mount({ enabled: false })
  const first = request('first')
  const second = request('second')
  await dispatch(first)
  expect(host.firstElementChild?.getAttribute('data-pending')).toBe('true')
  await dispatch(second)
  expect(first.reject).toHaveBeenCalledWith(expect.objectContaining({ message: 'Unread navigation was superseded' }))
  expect(revealMessage).not.toHaveBeenCalled()

  const failure = new Error('read failed')
  revealMessage.mockRejectedValueOnce(failure)
  await mount()
  expect(revealMessage).toHaveBeenCalledOnce()
  expect(revealMessage).toHaveBeenCalledWith('second', undefined)
  expect(second.reject).toHaveBeenCalledWith(failure)
  expect(host.firstElementChild?.getAttribute('data-pending')).toBe('false')
})

it('rejects an in-flight reveal after the active chat changes', async () => {
  let settle!: () => void
  revealMessage.mockImplementationOnce(() => new Promise(resolve => { settle = resolve }))
  await mount()
  const pending = request('in-flight')
  await dispatch(pending)
  expect(revealMessage).toHaveBeenCalledWith('in-flight', undefined)
  await mount({ activeChatId: 'chat-b' })
  await act(async () => settle())
  expect(pending.reject).toHaveBeenCalledOnce()
  expect(pending.reject).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }))
  expect(pending.confirm).not.toHaveBeenCalled()
  expect(setFlashMessageId).not.toHaveBeenCalled()
})
