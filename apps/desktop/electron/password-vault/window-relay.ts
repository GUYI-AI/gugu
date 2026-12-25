import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { PASSWORD_SAVE_CARD_RPC } from '@gugu/core/shared/passwordCardCipher'
import { callWindow } from '../server/window-calls'
import { passwordCardUnavailable } from './save-card-host'
import { PASSWORD_AGENT_RPC, PASSWORD_DESKTOP_AWAY, PASSWORD_WINDOW_CALL, type WindowRelay } from './server-delivery'

/**
 * The account's servers and phones ask this computer for its passwords by device RPC, which its account process answers;
 * the vault is the window's. So each request goes on to the window, with who asked, and its answer goes back unread.
 */
const relay = (rpc: WindowRelay['rpc'], unavailable: () => { error: { code: string; message: string } }): DeviceRpcHandlers[string] =>
  async (payload, ctx) => {
    try { return await callWindow(PASSWORD_WINDOW_CALL, { rpc, user: ctx.request.user_id, payload } satisfies WindowRelay) as Awaited<ReturnType<DeviceRpcHandlers[string]>> }
    catch { return unavailable() }
  }
export const passwordWindowRelayHandlers = (): DeviceRpcHandlers => ({
  [PASSWORD_AGENT_RPC]: relay(PASSWORD_AGENT_RPC, () => ({ error: { code: PASSWORD_DESKTOP_AWAY, message: 'The window that keeps the passwords is away' } })),
  [PASSWORD_SAVE_CARD_RPC]: relay(PASSWORD_SAVE_CARD_RPC, passwordCardUnavailable),
})
