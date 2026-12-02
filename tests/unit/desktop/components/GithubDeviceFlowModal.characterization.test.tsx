// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GithubDeviceFlowModal } from '@renderer/lib/components/github-device-flow-modal'
import { createEventEmitter } from '@shared/lib/ipc/events'
import { githubAuthDeviceCodeChannel, githubAuthErrorChannel, githubAuthSuccessChannel } from '@shared/events/githubEvents'
import type { GitHubUser } from '@shared/github'
import type { LibraryHost } from '@renderer/features/library/library-host'

const io = vi.hoisted(() => ({
  copy: vi.fn<(text: string) => Promise<void>>(),
  open: vi.fn<(url: string) => Promise<void>>(),
  cancelLocal: vi.fn(),
  cancelHost: vi.fn(),
  toast: vi.fn(),
  notify: vi.fn(),
  close: vi.fn(),
  success: vi.fn<(result: void) => void>(),
  error: vi.fn<(reason: string) => void>(),
}))

vi.mock('@/lib/notices', () => ({ notify: io.notify }))
vi.mock('@/lib/connection-copy', () => ({}))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))
vi.mock('@/platform', () => ({ platform: { writeClipboardText: io.copy } }))
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string) => key }),
}))
vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }))
vi.mock('@renderer/lib/hooks/use-toast', () => ({ useToast: () => ({ toast: io.toast }) }))
vi.mock('@renderer/lib/ipc', () => ({ rpc: { app: { openExternal: io.open } } }))
vi.mock('@renderer/lib/open-shell-feedback', () => ({ openShellFeedback: vi.fn() }))
vi.mock('@renderer/lib/providers/github-context-provider', () => ({ cancelGithubConnect: io.cancelLocal }))
vi.mock('@renderer/features/library/library-host', () => ({ useLibraryHost: () => host }))
vi.mock('@renderer/features/library/library-host-scope', () => ({
  LibraryHostScope: ({ children }: ComponentProps<'div'>) => children,
  LibraryHostFieldset: ({ children }: ComponentProps<'fieldset'>) => children,
  LibraryHostDialogStatus: () => null,
}))
vi.mock('@renderer/lib/ui/dialog', () => ({
  DialogHeader: (props: ComponentProps<'header'>) => <header {...props} />,
  DialogTitle: (props: ComponentProps<'h2'>) => <h2 {...props} />,
  DialogContentArea: (props: ComponentProps<'div'>) => <div {...props} />,
  DialogFooter: (props: ComponentProps<'footer'>) => <footer {...props} />,
}))

const listeners = new Map<string, (data: unknown) => void>()
const events = createEventEmitter({
  on(name, listener) {
    listeners.set(name, listener)
    return () => { listeners.delete(name) }
  },
  emit(name, data) {
    listeners.get(name)?.(data)
  },
})

type DeviceFlowHost = Pick<LibraryHost, 'remote' | 'connectionMetadataExpected'> & {
  github: Pick<LibraryHost['github'], 'onEvent' | 'authCancel'>
}

const remote = { deviceId: 'remote', deviceLabel: 'Remote', online: true, lastSeenAt: null } satisfies NonNullable<LibraryHost['remote']>
const user = { id: 12, login: 'fixture', name: 'Fixture', email: '', avatar_url: '' } satisfies GitHubUser
const first = { userCode: 'FAKE-ONE', verificationUri: 'https://example.test/first', expiresIn: 45, interval: 5 }
const second = { ...first, userCode: 'FAKE-TWO', verificationUri: 'https://example.test/second' }
let host: DeviceFlowHost
let root: Root | undefined
let container: HTMLDivElement

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  io.copy.mockResolvedValue()
  io.open.mockResolvedValue()
  host = { remote: null, github: { onEvent: events.on, authCancel: io.cancelHost } }
  container = document.createElement('div')
  document.body.append(container)
})

afterEach(async () => {
  await dismiss()
  container.remove()
  listeners.clear()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function render() {
  root = createRoot(container)
  await act(async () => { root?.render(<GithubDeviceFlowModal onSuccess={io.success} onClose={io.close} onError={io.error} />) })
}

async function dismiss() {
  await act(async () => { root?.unmount() })
  root = undefined
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

describe('GitHub device flow modal', () => {
  it('copies the first code and opens its URL once while showing the newest code', async () => {
    await render()
    expect(container.textContent).toContain('github.deviceLoading')
    await act(async () => {
      events.emit(githubAuthDeviceCodeChannel, first)
      events.emit(githubAuthDeviceCodeChannel, second)
    })
    expect(io.copy).toHaveBeenCalledExactlyOnceWith(first.userCode)
    expect(container.textContent).toContain(second.userCode)
    expect(io.open).not.toHaveBeenCalled()
    await advance(3000)
    expect(io.open).toHaveBeenCalledExactlyOnceWith(first.verificationUri)
    expect(container.textContent).not.toContain('github.deviceOpening')

    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })) })
    expect(io.open.mock.calls).toEqual([[first.verificationUri], [second.verificationUri]])
  })

  it('shows the connected account, closes after a second, and does not cancel completed authentication', async () => {
    await render()
    await act(async () => { events.emit(githubAuthSuccessChannel, { user }) })
    expect(container.textContent).toContain('@fixture')
    expect(io.success).not.toHaveBeenCalled()
    await advance(1000)
    expect(io.success).toHaveBeenCalledTimes(1)

    await dismiss()
    expect(io.cancelLocal).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })

  it('reports local failure and cancels the unfinished local flow on unmount', async () => {
    await render()
    await act(async () => { events.emit(githubAuthErrorChannel, { error: 'refused', message: 'Code refused' }) })
    expect(container.textContent).toContain('github.deviceFailed')
    expect(io.error).toHaveBeenCalledExactlyOnceWith('refused')
    expect(io.toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ variant: 'destructive' }))

    await dismiss()
    expect(io.cancelLocal).toHaveBeenCalledTimes(1)
    expect(io.cancelHost).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })

  it('closes a busy owner connection without sending a failure notice', async () => {
    host = { ...host, remote, connectionMetadataExpected: true }
    await render()
    await act(async () => {
      events.emit(githubAuthErrorChannel, { error: 'connection_application_busy', message: 'Busy' })
    })
    expect(io.error).toHaveBeenCalledExactlyOnceWith('connection_application_busy')
    expect(io.close).toHaveBeenCalledTimes(1)
    expect(io.notify).not.toHaveBeenCalled()
    expect(io.toast).not.toHaveBeenCalled()

    await dismiss()
    expect(io.cancelHost).toHaveBeenCalledTimes(1)
    expect(io.cancelLocal).not.toHaveBeenCalled()
  })
})
