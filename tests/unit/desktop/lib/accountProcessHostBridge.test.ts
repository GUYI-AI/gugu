/**
 * Accounts in their own processes: the session page's host is the signed-in account's process,
 * reached over the local link. Its session calls never reach a handler of the window; what only the window answers
 * (its browser, App views, share card) stays with it.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  accountProcessAnswers,
  createAccountProcessHostBridge,
  type AccountProcessHomeSource,
  type PageAccountSource,
} from '../../../../apps/desktop/src/lib/session/account-process-host-bridge'
import { SESSION_HOST_CLIENT_HEARTBEAT_MS, type SessionHostPipe, type SessionHostPipeOpener } from '../../../../apps/desktop/src/session/shared/lib/ipc/session-host-client'
import { decodeHostWsMessage, encodeHostWsMessage } from '../../../../apps/desktop/src/session/shared/lib/ipc/host-ws-protocol'
import { SESSION_SHELL_CHANNELS, AGENT_CONTEXT_CHANNEL, AGENT_HOLDING_CHANNEL, OPEN_AGENT_FILE_CHANNEL } from '../../../../apps/desktop/src/session/shared/lib/ipc/shell-port'
import { SESSION_HOST_BRIDGE_KEY, type SessionHostBridge } from '../../../../apps/desktop/src/session/renderer/lib/electron-api'
import { desktopIpc } from '../../../../apps/desktop/src/platform/desktopIpc'
import type { AccountProcessHome } from '../../../../apps/desktop/shared/account-process-mode'

function windowBridge() {
  return {
    invoke: vi.fn(async (channel: string) => `window:${channel}`),
    eventSend: vi.fn(),
    eventOn: vi.fn(() => () => undefined),
    getPathForFile: vi.fn(() => '/picked'),
    requestWirePort: vi.fn(async () => undefined),
  } satisfies SessionHostBridge
}

/**
 * The page signed in as `account` and the window serving it: `device`, or still coming up (`comingUp`), or none of it
 * (signed out). `set` moves the page first, then the window, as a sign-in reaches them.
 */
function homeSource(initial: string | null, initiallyComingUp = false, initialAccount = 'acct-a') {
  const signedIn = initial !== null || initiallyComingUp
  const both = pageAndHome(signedIn ? initialAccount : null, signedIn ? { accountId: initialAccount, deviceId: initial, down: false } : null)
  return {
    both,
    set(next: string | null, nextComingUp = false, nextAccount = both.page.account() ?? 'acct-a') {
      const on = next !== null || nextComingUp
      both.setPage(on ? nextAccount : null)
      both.setHome(on ? { accountId: nextAccount, deviceId: next, down: false } : null)
    },
  }
}

/** Each device's pipe answers every invoke with `<device>:<channel>`. */
function devicePipes() {
  const opened: string[] = []
  const pipes = new Map<string, { close: ReturnType<typeof vi.fn> }>()
  const openPipe = (deviceId: string): SessionHostPipeOpener => async ({ onFrame }) => {
    opened.push(deviceId)
    const close = vi.fn()
    pipes.set(deviceId, { close })
    const pipe: SessionHostPipe = {
      send: (frame) => {
        const message = decodeHostWsMessage(frame) as { t: string; id?: number; channel?: string }
        if (message.t === 'invoke') queueMicrotask(() => onFrame(encodeHostWsMessage({ t: 'result', id: message.id!, ok: true, value: `${deviceId}:${message.channel}` })))
      },
      close,
    }
    return pipe
  }
  return { opened, pipes, openPipe }
}

type Home = AccountProcessHome | null
/** The page's sign-in (undefined while it restores a saved one) and the window's home, as the bridge reads them. */
function pageAndHome(initialPage: string | null | undefined, initialHome: Home) {
  let page = initialPage
  let home = initialHome
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  const notify = () => { for (const listener of [...listeners]) listener() }
  return {
    page: { account: () => page, subscribe } satisfies PageAccountSource,
    home: { home: () => home, subscribe } satisfies AccountProcessHomeSource,
    setPage(next: string | null) { page = next; notify() },
    setHome(next: Home) { home = next; notify() },
  }
}

function bridgeWith(both: ReturnType<typeof pageAndHome>, openPipe: (deviceId: string) => SessionHostPipeOpener, window: SessionHostBridge = windowBridge()) {
  return createAccountProcessHostBridge({ window, home: both.home, signedIn: both.page, openPipe, messages: () => ({}), deliverPortToPage: () => undefined })
}

describe('account process host bridge', () => {
  it('sends the session host calls to the account process, never to a handler of the window', async () => {
    const window = windowBridge()
    const home = homeSource('device-a')
    const { openPipe, opened } = devicePipes()
    const { bridge, client } = bridgeWith(home.both, openPipe, window)
    try {
      await expect(bridge.invoke('appSettings.getWithMeta')).resolves.toBe('device-a:appSettings.getWithMeta')
      await expect(bridge.invoke('tasks.list', { projectId: 'p1' })).resolves.toBe('device-a:tasks.list')
      await expect(bridge.invoke('app.openInMenu')).resolves.toBe('device-a:app.openInMenu')
      await expect(bridge.invoke('app.rememberOpenIn', 'vscode')).resolves.toBe('device-a:app.rememberOpenIn')
      // The shell ports that speak for the machine holding the sessions go there too.
      await expect(bridge.invoke(SESSION_SHELL_CHANNELS.sessionPeers)).resolves.toBe(`device-a:${SESSION_SHELL_CHANNELS.sessionPeers}`)
      await expect(bridge.invoke(AGENT_HOLDING_CHANNEL, [])).resolves.toBe(`device-a:${AGENT_HOLDING_CHANNEL}`)
      expect(window.invoke).not.toHaveBeenCalled()
      expect(opened).toEqual(['device-a'])
    } finally {
      client.close()
    }
  })

  it('keeps what only the window answers with the window', async () => {
    const window = windowBridge()
    const home = homeSource('device-a')
    const { openPipe, opened } = devicePipes()
    const { bridge, client } = bridgeWith(home.both, openPipe, window)
    try {
      await expect(bridge.invoke('browser.mountPage', 'https://example.com')).resolves.toBe('window:browser.mountPage')
      await expect(bridge.invoke('app.openSelectDirectoryDialog', { title: 't', message: 'm' })).resolves.toBe('window:app.openSelectDirectoryDialog')
      await expect(bridge.invoke('app.getAppVersion')).resolves.toBe('window:app.getAppVersion')
      await expect(bridge.invoke('workspace.files.createDocumentPreview', {})).resolves.toBe('window:workspace.files.createDocumentPreview')
      await expect(bridge.invoke(SESSION_SHELL_CHANNELS.fatalBoot, 'x')).resolves.toBe(`window:${SESSION_SHELL_CHANNELS.fatalBoot}`)
      expect(bridge.getPathForFile({} as File)).toBe('/picked')
      expect(opened).toEqual([])
    } finally {
      client.close()
    }
  })

  it('classifies channels by who holds what they are about', () => {
    expect(accountProcessAnswers('appSettings.getWithMeta')).toBe(true)
    expect(accountProcessAnswers('updates:check')).toBe(false)
    expect(accountProcessAnswers(SESSION_SHELL_CHANNELS.agentNames)).toBe(true)
    // The screen in front of the person: its dialogs, App views and the previews it serves.
    expect(accountProcessAnswers('app.openIn')).toBe(false)
    expect(accountProcessAnswers('app.openSelectDirectoryDialog')).toBe(false)
    expect(accountProcessAnswers('extensions.bindSurface')).toBe(false)
    expect(accountProcessAnswers('extensions.captureWidget')).toBe(false)
    expect(accountProcessAnswers('resourceMonitor.capture')).toBe(false)
    expect(accountProcessAnswers('resourceMonitor.deepSample')).toBe(false)
    expect(accountProcessAnswers('app.askSavePath')).toBe(false)
    expect(accountProcessAnswers('pty.persistClipboardImage')).toBe(false)
    expect(accountProcessAnswers('workspace.files.createDocumentPreview')).toBe(false)
    // The account's: its Apps and their links, its layout memory, its task folder, its resource history, its idle reclamation.
    expect(accountProcessAnswers('extensions.openLink')).toBe(true)
    expect(accountProcessAnswers('extensions.list')).toBe(true)
    expect(accountProcessAnswers('viewState.restoreNavigation')).toBe(true)
    expect(accountProcessAnswers('app.getSessionHomeDir')).toBe(true)
    expect(accountProcessAnswers('resourceMonitor.history')).toBe(true)
    expect(accountProcessAnswers('resourceMonitor.exportHistory')).toBe(true)
    expect(accountProcessAnswers('extensions.exportInstalled')).toBe(true)
    expect(accountProcessAnswers('sessions.reportSessionsOnScreen')).toBe(true)
  })

  it('refuses a request of a window namespace that the routing table does not name, rather than guessing a side', () => {
    expect(() => accountProcessAnswers('extensions.notAProcedure')).toThrow(/No route for extensions\.notAProcedure/)
    expect(() => accountProcessAnswers('app')).toThrow(/No route for app/)
  })

  // The page asks through desktopIpc() alone: the session host's procedures (the machine's agent questions, the message
  // store, usage) reach the session host, and what belongs to the screen (a shell port of the window) stays with the
  // window. With the switch off that is the window's own answer to all of them; with it on, the bridge routes each by the
  // one table (account-process-routes.ts) — no caller picks a side.
  it('sends what the page asks through desktopIpc() to the account process when it is the session host, and the window\'s own requests to the window', async () => {
    const window = windowBridge()
    vi.stubGlobal('window', { electronAPI: window })
    try {
      await expect(desktopIpc()!.invoke(AGENT_CONTEXT_CHANNEL, 'agent-1')).resolves.toBe(`window:${AGENT_CONTEXT_CHANNEL}`)
      await expect(desktopIpc()!.invoke('imMessages.coverage', {})).resolves.toBe('window:imMessages.coverage')
      const home = homeSource('device-a')
      const { openPipe } = devicePipes()
      const { bridge, client } = bridgeWith(home.both, openPipe, window)
      ;(globalThis.window as unknown as Record<string, unknown>)[SESSION_HOST_BRIDGE_KEY] = bridge
      try {
        window.invoke.mockClear()
        const ipc = desktopIpc()!
        await expect(ipc.invoke(AGENT_CONTEXT_CHANNEL, 'agent-1')).resolves.toBe(`device-a:${AGENT_CONTEXT_CHANNEL}`)
        await expect(ipc.invoke(AGENT_HOLDING_CHANNEL, [])).resolves.toBe(`device-a:${AGENT_HOLDING_CHANNEL}`)
        await expect(ipc.invoke(OPEN_AGENT_FILE_CHANNEL, 'agent-1', 'a.md')).resolves.toBe(`device-a:${OPEN_AGENT_FILE_CHANNEL}`)
        await expect(ipc.invoke('imMessages.coverage', {})).resolves.toBe('device-a:imMessages.coverage')
        await expect(ipc.rpc.usage.localDaily({ from: '2026-12-01', to: '2026-12-20' })).resolves.toBe('device-a:usage.localDaily')
        expect(window.invoke).not.toHaveBeenCalled()
        await expect(ipc.invoke('server-ssh-machines:describe')).resolves.toBe('window:server-ssh-machines:describe')
        expect(window.invoke).toHaveBeenCalledTimes(1)
      } finally {
        client.close()
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('holds what the page asks on a start with a saved sign-in until the window hears of it and its process serves', async () => {
    const both = pageAndHome(undefined, null)
    const { openPipe, opened } = devicePipes()
    const { bridge, client } = bridgeWith(both, openPipe)
    try {
      const early = bridge.invoke('tasks.list')
      const settled = vi.fn()
      early.then(settled, settled)
      await new Promise((resolve) => setTimeout(resolve, 20))
      both.setPage('acct-a')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(settled).not.toHaveBeenCalled()
      both.setHome({ accountId: 'acct-a', deviceId: null, down: false })
      both.setHome({ accountId: 'acct-a', deviceId: 'device-a', down: false })
      await expect(early).resolves.toBe('device-a:tasks.list')
      expect(opened).toEqual(['device-a'])
    } finally {
      client.close()
    }
  })

  it('holds what the page asks right after it signs in, while the window still says signed out', async () => {
    const both = pageAndHome(null, null)
    const { openPipe, opened } = devicePipes()
    const { bridge, client } = bridgeWith(both, openPipe)
    try {
      await expect(bridge.invoke('tasks.list')).rejects.toMatchObject({ code: 'unreachable' })
      both.setPage('acct-a')
      const early = bridge.invoke('tasks.list')
      const settled = vi.fn()
      early.then(settled, settled)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(settled).not.toHaveBeenCalled()
      both.setHome({ accountId: 'acct-a', deviceId: 'device-a', down: false })
      await expect(early).resolves.toBe('device-a:tasks.list')
      expect(opened).toEqual(['device-a'])
    } finally {
      client.close()
    }
  })

  it('opens no window while no account process serves, and opens one as soon as it does', async () => {
    const home = homeSource(null)
    const { openPipe, opened } = devicePipes()
    const { bridge, client } = bridgeWith(home.both, openPipe)
    try {
      await expect(bridge.invoke('tasks.list')).rejects.toMatchObject({ code: 'unreachable' })
      expect(opened).toEqual([])
      home.set('device-a')
      await vi.waitFor(() => expect(opened).toEqual(['device-a']))
      await expect(bridge.invoke('tasks.list')).resolves.toBe('device-a:tasks.list')
    } finally {
      client.close()
    }
  })

  // A new account's first run asks before its process has served (about 2 s): those requests wait for it, and the window
  // opens once, on its device. Nothing is retried.
  it('holds the requests made while the account process comes up, and answers them once it serves', async () => {
    const home = homeSource(null, true)
    const { openPipe, opened } = devicePipes()
    const { bridge, client } = bridgeWith(home.both, openPipe)
    try {
      const early = bridge.invoke('tasks.list')
      const settled = vi.fn()
      early.then(settled, settled)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(settled).not.toHaveBeenCalled()
      expect(opened).toEqual([])
      home.set('device-a')
      await expect(early).resolves.toBe('device-a:tasks.list')
      expect(opened).toEqual(['device-a'])
    } finally {
      client.close()
    }
  })

  it('tells the waiting requests at once when the account process does not come up', async () => {
    const home = homeSource(null, true)
    const { openPipe, opened } = devicePipes()
    const { bridge, client } = bridgeWith(home.both, openPipe)
    try {
      const early = bridge.invoke('tasks.list')
      home.both.setHome({ accountId: 'acct-a', deviceId: null, down: true })
      await expect(early).rejects.toMatchObject({ code: 'unreachable' })
      expect(opened).toEqual([])
    } finally {
      client.close()
    }
  })

  it('leaves the account before at once on a switch, and waits for the next one\'s process', async () => {
    const home = homeSource('device-a')
    const { openPipe, opened, pipes } = devicePipes()
    const { bridge, client } = bridgeWith(home.both, openPipe)
    try {
      await expect(bridge.invoke('tasks.list')).resolves.toBe('device-a:tasks.list')
      home.set(null, true, 'acct-b')
      await vi.waitFor(() => expect(pipes.get('device-a')!.close).toHaveBeenCalled())
      const waiting = bridge.invoke('tasks.list')
      home.set('device-b', false, 'acct-b')
      await expect(waiting).resolves.toBe('device-b:tasks.list')
      expect(opened).toEqual(['device-a', 'device-b'])
    } finally {
      client.close()
    }
  })

  // Review: a request asked while A's process comes up must not go out on B's when the window switches to B before A
  // served; settings or a new project would land in the other account.
  it('never sends a request asked under one account to another account\'s process', async () => {
    const home = homeSource(null, true, 'acct-a')
    const { openPipe, opened } = devicePipes()
    const { bridge, client } = bridgeWith(home.both, openPipe)
    try {
      const askedUnderA = bridge.invoke('tasks.list')
      home.set(null, true, 'acct-b')
      home.set('device-b', false, 'acct-b')
      await expect(askedUnderA).rejects.toMatchObject({ code: 'unreachable' })
      await expect(bridge.invoke('tasks.list')).resolves.toBe('device-b:tasks.list')
      expect(opened).toEqual(['device-b'])
    } finally {
      client.close()
    }
  })

  // Review: A's device is known and its window is still opening when the window switches to B. The request waiting on
  // that opening was asked under A: it fails, rather than following the next opening out to B's process.
  it('fails a request waiting on the account before\'s opening when the window switches account', async () => {
    const home = homeSource('device-a')
    const invoked: string[] = []
    const openPipe = (deviceId: string): SessionHostPipeOpener => ({ onFrame }) => {
      if (deviceId === 'device-a') return new Promise<SessionHostPipe>(() => undefined)
      return Promise.resolve({
        send: (frame) => {
          const message = decodeHostWsMessage(frame) as { t: string; id?: number; channel?: string }
          if (message.t !== 'invoke') return
          invoked.push(`${deviceId}:${message.channel}`)
          queueMicrotask(() => onFrame(encodeHostWsMessage({ t: 'result', id: message.id!, ok: true, value: `${deviceId}:${message.channel}` })))
        },
        close: vi.fn(),
      })
    }
    const { bridge, client } = bridgeWith(home.both, openPipe)
    try {
      const askedUnderA = bridge.invoke('tasks.list')
      await Promise.resolve()
      home.set(null, true, 'acct-b')
      home.set('device-b', false, 'acct-b')
      await expect(askedUnderA).rejects.toMatchObject({ code: 'unreachable' })
      expect(invoked).toEqual([])
      await expect(bridge.invoke('tasks.list')).resolves.toBe('device-b:tasks.list')
    } finally {
      client.close()
    }
  })

  // The same account's process came up again while the window to the one before was still opening: what waits on that
  // opening was asked under this account, so it follows to the new process.
  it('hands a request waiting on the opening to the same account\'s new process', async () => {
    const home = homeSource('device-a1')
    const invoked: string[] = []
    const openPipe = (deviceId: string): SessionHostPipeOpener => ({ onFrame }) => {
      if (deviceId === 'device-a1') return new Promise<SessionHostPipe>(() => undefined)
      return Promise.resolve({
        send: (frame) => {
          const message = decodeHostWsMessage(frame) as { t: string; id?: number; channel?: string }
          if (message.t !== 'invoke') return
          invoked.push(`${deviceId}:${message.channel}`)
          queueMicrotask(() => onFrame(encodeHostWsMessage({ t: 'result', id: message.id!, ok: true, value: `${deviceId}:${message.channel}` })))
        },
        close: vi.fn(),
      })
    }
    const { bridge, client } = bridgeWith(home.both, openPipe)
    try {
      const waiting = bridge.invoke('tasks.list')
      await Promise.resolve()
      home.set('device-a2', false, 'acct-a')
      await expect(waiting).resolves.toBe('device-a2:tasks.list')
      expect(invoked).toEqual(['device-a2:tasks.list'])
    } finally {
      client.close()
    }
  })

  it('fails what waits at once when the page signs out', async () => {
    const home = homeSource(null, true)
    const { openPipe, opened } = devicePipes()
    const { bridge, client } = bridgeWith(home.both, openPipe)
    try {
      const early = bridge.invoke('tasks.list')
      home.both.setPage(null)
      await expect(early).rejects.toMatchObject({ code: 'unreachable' })
      expect(opened).toEqual([])
    } finally {
      client.close()
    }
  })

  // The page has signed in as B and the window has not heard yet: it still serves A. What the page asks now is B's.
  it('never sends what the page asks as the next account to the process of the one before', async () => {
    const home = homeSource('device-a')
    const { openPipe, opened } = devicePipes()
    const { bridge, client } = bridgeWith(home.both, openPipe)
    try {
      await expect(bridge.invoke('tasks.list')).resolves.toBe('device-a:tasks.list')
      home.both.setPage('acct-b')
      const askedAsB = bridge.invoke('tasks.list')
      const settled = vi.fn()
      askedAsB.then(settled, settled)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(settled).not.toHaveBeenCalled()
      home.both.setHome({ accountId: 'acct-b', deviceId: 'device-b', down: false })
      await expect(askedAsB).resolves.toBe('device-b:tasks.list')
      expect(opened).toEqual(['device-a', 'device-b'])
    } finally {
      client.close()
    }
  })

  it('moves to the account process of the account signed in now', async () => {
    const home = homeSource('device-a')
    const { openPipe, opened, pipes } = devicePipes()
    const { bridge, client } = bridgeWith(home.both, openPipe)
    try {
      await expect(bridge.invoke('tasks.list')).resolves.toBe('device-a:tasks.list')
      home.set('device-b', false, 'acct-b')
      await vi.waitFor(() => expect(opened).toEqual(['device-a', 'device-b']))
      expect(pipes.get('device-a')!.close).toHaveBeenCalled()
      await expect(bridge.invoke('tasks.list')).resolves.toBe('device-b:tasks.list')
    } finally {
      client.close()
    }
  })

  it('tells both the window and the account process what the page sends on an event channel', async () => {
    const window = windowBridge()
    const home = homeSource('device-a')
    const sent: unknown[] = []
    const openPipe = (deviceId: string): SessionHostPipeOpener => async ({ onFrame }) => ({
      send: (frame) => {
        const message = decodeHostWsMessage(frame) as { t: string; id?: number }
        sent.push(message)
        if (message.t === 'invoke') queueMicrotask(() => onFrame(encodeHostWsMessage({ t: 'result', id: message.id!, ok: true, value: deviceId })))
      },
      close: () => undefined,
    })
    const { bridge, client } = bridgeWith(home.both, openPipe, window)
    try {
      await bridge.invoke('tasks.list')
      bridge.eventSend('session:open-file-in-pane-result', { requestId: 'r1' })
      expect(window.eventSend).toHaveBeenCalledWith('session:open-file-in-pane-result', { requestId: 'r1' })
      await vi.waitFor(() => expect(sent).toContainEqual({ t: 'send', channel: 'session:open-file-in-pane-result', data: { requestId: 'r1' } }))
    } finally {
      client.close()
    }
  })

  it('beats on the link while idle, so the account process keeps the window it opened', async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    const openPipe = (): SessionHostPipeOpener => async () => ({
      send: (frame) => { sent.push((decodeHostWsMessage(frame) as { t: string }).t) },
      close: vi.fn(),
    })
    const { client } = bridgeWith(homeSource('device-a').both, openPipe)
    try {
      await client.connect()
      sent.length = 0
      await vi.advanceTimersByTimeAsync(SESSION_HOST_CLIENT_HEARTBEAT_MS * 3)
      expect(sent.filter((t) => t === 'hb').length).toBeGreaterThanOrEqual(3)
    } finally {
      client.close()
      vi.useRealTimers()
    }
  })
})
