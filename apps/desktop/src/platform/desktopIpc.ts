import { createRPCClient } from '@shared/lib/ipc/rpc'
import type { RpcRouter } from '../../electron/session/main/rpc'
import { electronBridge } from './electronBridge'

/**
 * 只有桌面版才有的主进程通道(例如「设置 → 设备」里经本机 ssh 做的那些事:列出用 SSH 装上的机器、卸载咕咕 server)。
 * 网页与手机没有这条路,返回 null —— 调用方据此不显示这些入口,❌ 假装能做。
 *
 * 产品代码经这里拿,❌ 直接摸 window.electronAPI(.eslintrc.cjs 的 ipcBridgeGate;它经 electronBridge 把主进程的错误原样抛回来)。
 */
export type DesktopIpc = NonNullable<ReturnType<typeof desktopIpc>>

export function desktopIpc() {
  const api = electronBridge()
  if (!api || typeof api.invoke !== 'function' || typeof api.eventOn !== 'function') return null
  const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => api.invoke(channel, ...args)
  return {
    invoke,
    get rpc() { return createRPCClient<RpcRouter<'desktop'>>(invoke) },
    eventOn: (channel: string, callback: (data: unknown) => void) => api.eventOn(channel, callback),
  }
}
