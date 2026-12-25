import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { PASSWORD_SAVE_CARD_RPC } from '@gugu/core/shared/passwordCardCipher'
import { callWindow } from '../server/window-calls'
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../foundation/server/attach-protocol'
import type { passwordVaultForHost } from './beta-host'
import { VaultError, type VaultCode } from './contracts'
import { passwordCardUnavailable } from './save-card-host'
import { PASSWORD_AGENT_RPC, PASSWORD_DESKTOP_AWAY, PASSWORD_WINDOW_CALL, PasswordAccountNotShownError, type WindowHost, type WindowRelay } from './server-delivery'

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

/** What the window answered, or its refusal as the vault's own error. */
async function askVault(asked: WindowHost): Promise<unknown> {
  let answer: { result?: unknown; error?: { code: VaultCode } }
  try { answer = await callWindow(PASSWORD_WINDOW_CALL, asked) as typeof answer }
  catch (error) { throw (error as { code?: unknown }).code === WINDOW_ACCOUNT_NOT_SHOWN ? new PasswordAccountNotShownError() : new VaultError('UNAVAILABLE') }
  if (answer.error) throw new VaultError(answer.error.code)
  return answer.result
}
/** The vault for the app itself in an account's own process (`passwordVaultForHost` in the window): each call asks the window, nothing is kept here. */
export const passwordVaultOfWindow: typeof passwordVaultForHost = Object.freeze({
  list: async (site) => await askVault({ op: 'hostList', ...(site === undefined ? {} : { site }) }) as Awaited<ReturnType<typeof passwordVaultForHost.list>>,
  save: async (input, credentialId) => await askVault({ op: 'hostSave', input, ...(credentialId ? { credentialId } : {}) }) as string,
  secret: async (credentialId, site) => await askVault({ op: 'hostSecret', credentialId, site }) as string | null,
  remove: async (credentialId) => { await askVault({ op: 'hostRemove', credentialId }) },
})
