import { createRPCClient } from '@shared/lib/ipc/rpc'
import type { RpcRouter } from '../../electron/session/main/rpc'
import { findSessionHostBridge } from '@/session/renderer/lib/electron-api'

/**
 * 只有桌面版才有的主进程通道(例如「设置 → 设备」里经本机 ssh 做的那些事:列出用 SSH 装上的机器、卸载咕咕 server)。
 * 网页与手机没有这条路,返回 null —— 调用方据此不显示这些入口,❌ 假装能做。
 *
 * 产品代码经这里拿,❌ 直接摸 window.electronAPI(im-architecture 闸门的 product-direct-electron-api 一项)。
 *
 * Every request and event goes through the session host bridge, which says which side answers a channel
 * (account-process-routes.ts): with accounts in their own processes the session host's procedures (messages, usage, the
 * machine's agent questions…) go to the signed-in account's process and what belongs to the screen stays with the window;
 * otherwise the bridge is the window's own API. One route, so the caller never picks a side.
 */
export type DesktopIpc = NonNullable<ReturnType<typeof desktopIpc>>

export function desktopIpc() {
  if (typeof window === 'undefined') return null
  const api = window.electronAPI
  if (!api || typeof api.invoke !== 'function' || typeof api.eventOn !== 'function') return null
  const bridge = findSessionHostBridge() ?? api
  const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => bridge.invoke(channel, ...args)
  return {
    invoke,
    get rpc() { return createRPCClient<RpcRouter<'desktop'>>(invoke) },
    eventOn: (channel: string, callback: (data: unknown) => void) => bridge.eventOn(channel, callback),
  }
}
