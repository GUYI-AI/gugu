// #6264 那台咕咕 server 换成和桌面匹配的那一版没成(设备行「更新没成功 · 重试」):人点「重试」。
// 走这台机器现成的设备 RPC 线(远程隧道经咕咕云,远程 SSH 经设备连接,deviceRpc.ts 按机器挑),一次请求,❌ 轮询。
// 那台机器收到后留一个比失败更晚的换版请求,守护进程下一轮就重新下载 / 换过去;结果随它的心跳回到设备行。
import { LEGACY_VERSION_RETRY_RPC, VERSION_ACTIVITY_RPC, VERSION_RETRY_RPC, VERSION_RESTART_RPC } from '@gugu/core/cloud/serverMachineHealth'
import { callDeviceRpc } from '../deviceRpc'

const VERSION_RPC_TIMEOUT_MS = 15_000

/** An unavailable or older host leaves the confirmation uncounted. */
export async function readServerVersionSwitchBusyAgents(deviceId: string): Promise<number | undefined> {
  try {
    const reply = await callDeviceRpc<{ busyAgents?: unknown }>(deviceId, VERSION_ACTIVITY_RPC, {}, { timeoutMs: VERSION_RPC_TIMEOUT_MS })
    const count = reply.result?.busyAgents
    return !reply.error && typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined
  } catch { return undefined }
}

export async function retryServerVersionMatch(deviceId: string): Promise<boolean> {
  const reply = await callDeviceRpc<{ requested?: boolean }>(deviceId, VERSION_RETRY_RPC, {}, { timeoutMs: VERSION_RPC_TIMEOUT_MS })
  if (reply.error) throw new Error(reply.error.message)
  return reply.result?.requested === true
}

/** 旧版本的账号进程只认旧的 retry RPC(它写的就是一个确认,守护进程把它算作对眼下目标的确认)。 */
/** The machine reports the accepted restart itself (its heartbeat's `waiting` outcome); the reply only says whether it was accepted. */
export type VersionRestartResult = { requested: boolean }
export async function restartServerVersionNow(deviceId: string, version: string, supportsConfirmedRestart: boolean): Promise<VersionRestartResult> {
  const reply = await callDeviceRpc<VersionRestartResult>(deviceId,
    supportsConfirmedRestart ? VERSION_RESTART_RPC : LEGACY_VERSION_RETRY_RPC,
    supportsConfirmedRestart ? { version, confirmed: true } : {}, { timeoutMs: VERSION_RPC_TIMEOUT_MS })
  if (reply.error) throw new Error(reply.error.message)
  return { requested: reply.result?.requested === true }
}
