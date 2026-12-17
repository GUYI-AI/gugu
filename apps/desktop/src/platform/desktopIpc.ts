import { createRPCClient } from '@shared/lib/ipc/rpc'
import type { RpcRouter } from '../../electron/session/main/rpc'
import { findSessionHostBridge } from '@/session/renderer/lib/electron-api'

/**
 * 只有桌面版才有的主进程通道(例如「设置 → 设备」里经本机 ssh 做的那些事:列出用 SSH 装上的机器、卸载咕咕 server)。
 * 网页与手机没有这条路,返回 null —— 调用方据此不显示这些入口,❌ 假装能做。
 *
 * 产品代码经这里拿,❌ 直接摸 window.electronAPI(im-architecture 闸门的 product-direct-electron-api 一项)。
 */
export type DesktopIpc = NonNullable<ReturnType<typeof desktopIpc>>

export function desktopIpc() {
  if (typeof window === 'undefined') return null
  const api = window.electronAPI
  if (!api || typeof api.invoke !== 'function' || typeof api.eventOn !== 'function') return null
  const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => api.invoke(channel, ...args)
  return {
    invoke,
    get rpc() { return createRPCClient<RpcRouter<'desktop'>>(invoke) },
    eventOn: (channel: string, callback: (data: unknown) => void) => api.eventOn(channel, callback),
  }
}

/**
 * The desktop's questions to the machine holding its sessions (machine-shell-channels.ts): the window itself, or, with
 * accounts in their own processes, the signed-in account's process. Both are behind the session host bridge, which routes
 * by channel (account-process-host-bridge.ts), so the caller does not know which. Null on the web and the phone.
 */
export function machineShellIpc(): { invoke: (channel: string, ...args: unknown[]) => Promise<unknown> } | null {
  if (!desktopIpc()) return null
  const bridge = findSessionHostBridge()
  if (!bridge) return null
  return { invoke: (channel, ...args) => bridge.invoke(channel, ...args) }
}
