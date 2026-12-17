// @@@account-process-bridge — with accounts in their own processes (shared/account-process-mode.ts) the window holds no
// sessions: the session page's host is the signed-in account's process, reached over the local link to its attach socket,
// as the web shell reaches its headless host (EmdashSessionFrame.tsx). Installed under the same bridge key at renderer
// boot (installAccountProcessHostBridge.ts). What only the computer showing the page answers (its windows, built-in browser, App views,
// previews, share card, feedback) stays with the window's own bridge: which side answers a request is one table
// (shared/lib/ipc/account-process-routes.ts).
import {
  createSessionHostClient,
  SESSION_HOST_CLIENT_HEARTBEAT_MS,
  type SessionHostBridgeApi,
  type SessionHostClient,
  type SessionHostClientMessages,
  type SessionHostPipeOpener,
} from '@/session/shared/lib/ipc/session-host-client'
import { channelSide } from '@/session/shared/lib/ipc/account-process-routes'
import type { SessionHostBridge } from '@/session/renderer/lib/electron-api'

/** Whether the account's process answers `channel`, not the window. */
export function accountProcessAnswers(channel: string): boolean {
  return channelSide(channel) === 'account'
}

export type AccountProcessHomeSource = {
  /** The device of the signed-in account's process once it serves; null while there is none. */
  deviceId(): string | null
  /** The account whose process this is (serving or coming up); null when none, or before the window has said. */
  accountId(): string | null
  /** No device yet, but one is coming: the window has not said yet, or the account's process is starting. */
  comingUp(): boolean
  subscribe(listener: () => void): () => void
}

export type AccountProcessHostBridge = { bridge: SessionHostBridge; client: SessionHostClient }

export function createAccountProcessHostBridge(options: {
  /** The window's own bridge (preload). */
  window: SessionHostBridge
  home: AccountProcessHomeSource
  /** The session host pipe to a device over its link (remoteSessionHost.ts `openMachineSessionHostPipe`). */
  openPipe: (deviceId: string) => SessionHostPipeOpener
  messages: () => Partial<SessionHostClientMessages>
  deliverPortToPage: (channel: string, port: MessagePort) => void
}): AccountProcessHostBridge {
  const { home } = options
  // While the account's process comes up (a new account's first seconds), the window opens once its device is known, and
  // the requests made meanwhile wait for it. Signed out, or its start failed: not reachable, and nothing waits. A wait is
  // for the account it began under (the first one the window names, if it had not said yet): another account's device
  // never answers it, so nothing asked under one account goes out to another's process.
  const notServing = () => Object.assign(new Error('No account process is serving on this computer'), { code: 'unreachable' })
  const servingDevice = (): Promise<string> => new Promise((resolve, reject) => {
    let account = home.accountId()
    const settle = (): boolean => {
      const now = home.accountId()
      if (account === null) account = now
      const deviceId = home.deviceId()
      if (now !== account) reject(notServing())
      else if (deviceId) resolve(deviceId)
      else if (!home.comingUp()) reject(notServing())
      else return false
      return true
    }
    if (settle()) return
    const off = home.subscribe(() => { if (settle()) off() })
  })
  const opener: SessionHostPipeOpener = (handlers) => servingDevice().then((deviceId) => options.openPipe(deviceId)(handlers))
  const client = createSessionHostClient(opener, {
    subscribeEvents: true,
    // The account's process drops a window that stays silent past its beat, as any session host does.
    heartbeatMs: SESSION_HOST_CLIENT_HEARTBEAT_MS,
    isReachable: () => home.deviceId() !== null || home.comingUp(),
    subscribeReachability: home.subscribe,
    messages: options.messages,
    deliverPortToPage: options.deliverPortToPage,
  })
  // The account's process changed: the window it has open is to the one before, so it opens anew, waiting for the current
  // one's device if that is still to come. Another account: what was asked under the one before fails, opening or not, and
  // none of it goes out to the new one. The same account's process come up again: the waiting requests follow. The first
  // device of a window that was waiting needs nothing: the opening that waits takes it.
  let device = home.deviceId()
  let signedIn = home.accountId()
  home.subscribe(() => {
    const previous = { device, account: signedIn }
    device = home.deviceId()
    signedIn = home.accountId()
    if (previous.account !== null && signedIn !== previous.account) client.startOver()
    else if (previous.device !== null && device !== previous.device) client.reconnectNow()
  })
  const account: SessionHostBridgeApi = client.api
  const window = options.window
  const bridge: SessionHostBridge = {
    invoke: (channel, ...args) => (accountProcessAnswers(channel) ? account : window).invoke(channel, ...args),
    // What the page sends on an event channel is a reply or a notice to whoever listens there: a request from the window
    // (menus, close handling) or from the account's process (an agent opening a file or a browser tab in a pane). Both are
    // told; a side not listening on that channel drops it. With no window open to the account's process, nothing of its
    // can be waiting for a reply.
    eventSend: (channel, data) => {
      window.eventSend(channel, data)
      if (client.state() === 'open') account.eventSend(channel, data)
    },
    // An event comes from the side that holds what it is about: the window's own (its windows, browser, menus) or the
    // account process's (sessions, terminals). Listening on both receives each from where it is sent.
    eventOn: (channel, cb) => {
      const offWindow = window.eventOn(channel, cb)
      const offAccount = account.eventOn(channel, cb)
      return () => {
        offWindow()
        offAccount()
      }
    },
    getPathForFile: (file) => window.getPathForFile(file),
    requestWirePort: (channel) => account.requestWirePort(channel),
    connection: { state: client.state, onStateChange: client.onStateChange },
  }
  return { bridge, client }
}
