// @@@task-fusion (#2802) / @@@task-web-host — 会话页取宿主桥的唯一入口。
//
// 桥有两个来源,按优先级:
//   1. window.__GUGU_TASK_HOST_BRIDGE__ —— 网页版:咕咕壳在加载会话页 bundle 前装上的 WebSocket 桥
//      (src/lib/session-host-ws-client.ts)。❌ 不装到 window.electronAPI:壳里多处拿它的真值判「是不是
//      Electron」,装了会把网页版误判成桌面版。
//   2. window.electronAPI —— 桌面版:preload 注入。它不接会话宿主,开机时账号进程的桥(1.)就装在它前面。
// 两个都没有 = 宿主没接线,**响亮失败**,不静默降级成「功能默默不工作」。
export type SessionHostBridge = Pick<NonNullable<Window['electronAPI']>, 'invoke' | 'eventSend' | 'eventOn' | 'getPathForFile'>
  & Pick<import('@shared/lib/ipc/session-host-client').SessionHostClient['api'], 'requestWirePort'>
  & { connection?: Pick<import('@shared/lib/ipc/session-host-client').SessionHostClient, 'state' | 'onStateChange'> }

export const SESSION_HOST_BRIDGE_KEY = '__GUGU_TASK_HOST_BRIDGE__'

export function findSessionHostBridge(): SessionHostBridge | null {
  if (typeof window === 'undefined') return null
  const injected = (window as unknown as Record<string, unknown>)[SESSION_HOST_BRIDGE_KEY]
  if (injected && typeof (injected as SessionHostBridge).invoke === 'function') {
    return injected as SessionHostBridge
  }
  return (window.electronAPI as SessionHostBridge | undefined) ?? null
}

/**
 * The link to this computer's own host going down (false) and coming back (true). Back, that host may be another process
 * than before (an account's process started again, account-process-host.ts @@@account-process-again) that knows nothing
 * this page subscribed or read. Never called for a host inside the window (preload): it has no link and lives as long as
 * the page.
 */
export function onLocalHostLinkChange(changed: (open: boolean) => void): () => void {
  const connection = findSessionHostBridge()?.connection
  if (!connection) return () => undefined
  let open = connection.state() === 'open'
  return connection.onStateChange((state) => {
    if ((state === 'open') === open) return
    open = state === 'open'
    changed(open)
  })
}

/** Whether this computer's own host can be asked now; always, for a host inside the window. */
export function localHostLinkOpen(): boolean {
  const connection = findSessionHostBridge()?.connection
  return !connection || connection.state() === 'open'
}

export function electronApi(): SessionHostBridge {
  const api = findSessionHostBridge()
  if (!api) {
    throw new Error('[session] host bridge unavailable: the desktop app lacks the preload injection, the web app lacks the task page host connection')
  }
  return api
}
