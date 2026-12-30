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
import type { AccountProcessHome } from '../../../shared/account-process-mode'

/** Whether the account's process answers `channel`, not the window. */
export function accountProcessAnswers(channel: string): boolean {
  return channelSide(channel) === 'account'
}

/** The window's account's process (accountProcessHome.ts). */
export type AccountProcessHomeSource = {
  home(): AccountProcessHome | null
  subscribe(listener: () => void): () => void
}

/** Who is signed in on the page, which holds the sign-in: undefined while it restores a saved one. */
export type PageAccountSource = {
  account(): string | null | undefined
  subscribe(listener: () => void): () => void
}

type AccountProcessHostBridge = { bridge: SessionHostBridge; client: SessionHostClient }

export function createAccountProcessHostBridge(options: {
  /** The window's own bridge (preload). */
  window: Omit<SessionHostBridge, 'requestWirePort' | 'connection'>
  home: AccountProcessHomeSource
  signedIn: PageAccountSource
  /** The session host pipe to a device over its link (remoteSessionHost.ts `openMachineSessionHostPipe`). */
  openPipe: (deviceId: string) => SessionHostPipeOpener
  messages: () => Partial<SessionHostClientMessages>
  deliverPortToPage: (channel: string, port: MessagePort) => void
}): AccountProcessHostBridge {
  const { home, signedIn } = options
  // The page holds the sign-in and tells the window after it shows it (renderer-is-auth-server): whether anyone is signed
  // in is the page's to say, and the window says whether that account's process serves. So a request made while the page
  // is signed in (or still restoring a saved sign-in) waits until the window serves that account's device: before the
  // window has heard of the account, and while its process comes up. It fails when the page signs out, and when the window
  // says that account's process will not serve. A wait is for the page's account it began under: another account's device
  // never answers it, so nothing asked under one account goes out to another's process.
  const subscribeBoth = (listener: () => void) => {
    const offHome = home.subscribe(listener)
    const offPage = signedIn.subscribe(listener)
    return () => {
      offHome()
      offPage()
    }
  }
  /** The page's account's process as the window says it, if the window speaks of that account yet. */
  const pageHome = (): AccountProcessHome | null => {
    const now = home.home()
    return now !== null && now.accountId === signedIn.account() ? now : null
  }
  const notServing = () => Object.assign(new Error('No account process is serving on this computer'), { code: 'unreachable' })
  const servingDevice = (): Promise<string> => new Promise((resolve, reject) => {
    let bound = signedIn.account()
    const settle = (): boolean => {
      const now = signedIn.account()
      if (now === undefined) return false
      if (bound === undefined) bound = now
      const served = pageHome()
      if (now === null || now !== bound || served?.down) reject(notServing())
      else if (served?.deviceId) resolve(served.deviceId)
      else return false
      return true
    }
    if (settle()) return
    const off = subscribeBoth(() => { if (settle()) off() })
  })
  const opener: SessionHostPipeOpener = (handlers) => servingDevice().then((deviceId) => options.openPipe(deviceId)(handlers))
  const client = createSessionHostClient(opener, {
    subscribeEvents: true,
    // The account's process drops a window that stays silent past its beat, as any session host does.
    heartbeatMs: SESSION_HOST_CLIENT_HEARTBEAT_MS,
    isReachable: () => signedIn.account() !== null && !pageHome()?.down,
    subscribeReachability: subscribeBoth,
    messages: options.messages,
    deliverPortToPage: options.deliverPortToPage,
  })
  // The page signed in as another account, or out: what was asked under the one before fails, opening or not, and none
  // of it goes out to the next one's process. The same account's process came up again: the window it has open is to the
  // one before, so it opens anew and the waiting requests follow. The first device of a window that was waiting needs
  // nothing: the opening that waits takes it.
  let pageAccount = signedIn.account()
  let device = pageHome()?.deviceId ?? null
  subscribeBoth(() => {
    const previous = { account: pageAccount, device }
    pageAccount = signedIn.account()
    device = pageHome()?.deviceId ?? null
    if (previous.account != null && pageAccount !== previous.account) client.startOver()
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
