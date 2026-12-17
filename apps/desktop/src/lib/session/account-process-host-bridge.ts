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
import { MACHINE_SHELL_CHANNELS } from '@/session/shared/lib/ipc/machine-shell-channels'
import { channelSide } from '@/session/shared/lib/ipc/account-process-routes'
import type { SessionHostBridge } from '@/session/renderer/lib/electron-api'

/** Shell ports (`sessionpage:…`, `app:…`) carry a colon; the session host's own procedures are `<namespace>.<procedure>`. */
function windowShellChannel(channel: string): boolean {
  const colon = channel.indexOf(':')
  return colon >= 0 && (channel.indexOf('.') < 0 || colon < channel.indexOf('.'))
}

/** Whether the account's process answers `channel`, not the window. */
export function accountProcessAnswers(channel: string): boolean {
  if (MACHINE_SHELL_CHANNELS.has(channel)) return true
  return !windowShellChannel(channel) && channelSide(channel) === 'account'
}

export type AccountProcessHomeSource = {
  /** The device of the signed-in account's process once it serves; null while there is none. */
  deviceId(): string | null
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
  // No account process serving (signed out, or it is still coming up): not reachable, and no window is opened for it.
  // It becomes reachable when its process reports ready with its device; the client then opens at once.
  const opener: SessionHostPipeOpener = (handlers) => {
    const deviceId = home.deviceId()
    if (!deviceId) return Promise.reject(Object.assign(new Error('No account process is serving on this computer'), { code: 'unreachable' }))
    return options.openPipe(deviceId)(handlers)
  }
  const client = createSessionHostClient(opener, {
    subscribeEvents: true,
    // The account's process drops a window that stays silent past its beat, as any session host does.
    heartbeatMs: SESSION_HOST_CLIENT_HEARTBEAT_MS,
    isReachable: () => home.deviceId() !== null,
    subscribeReachability: home.subscribe,
    messages: options.messages,
    deliverPortToPage: options.deliverPortToPage,
  })
  // The account's process changed (the window signed in as another account, or the process came up again with its device):
  // the window it has open is to the one before, so it opens anew on the current one.
  let device = home.deviceId()
  home.subscribe(() => {
    const next = home.deviceId()
    if (next === device) return
    device = next
    if (next) client.reconnectNow()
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
