import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { PASSWORD_SAVE_CARD_RPC } from '@gugu/core/shared/passwordCardCipher'
import { fillEntrySchema } from './fill-plan'
import { createDeviceKeyPair, keyPairFromSeed, type DeviceKeyPair } from './sync-crypto'
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../foundation/server/attach-protocol'

/**
 * 「本机送」(#2481): an Agent on a Gugu server uses a password the person's desktop keeps. The server never holds a
 * vault key. It asks the account's desktop over the device RPC; the desktop applies the credential's grants or asks
 * the person, and on use seals that one account and password to this server's own key. The server types them into a
 * private browser context (server-private-login.ts). Assumed for now: the server key travels with the request, so a
 * compromised cloud relaying it could stand in for the server (pinning it is a follow-up).
 */
export const PASSWORD_AGENT_RPC = 'password.agent'
/** The one error another machine receives. Do not expose the underlying operation's failure. */
export const passwordVaultUnavailable = () => ({ error: { code: 'PASSWORD_UNAVAILABLE', message: 'Password vault unavailable' } })

/**
 * With accounts in their own processes the desktop's account process is that server and the window of this computer
 * keeps the vault: the same request goes over the window's own link (server/window-calls.ts), and the window knows the
 * account by that link. It answers only for the account it shows; for any other it refuses (WINDOW_ACCOUNT_NOT_SHOWN),
 * reading nothing of a vault, and the Agent is told why.
 */
export const PASSWORD_WINDOW_CALL = 'password'
/** A failure the Agent is told in words: `code` is the status it reads. */
export abstract class PasswordToldError extends Error { abstract readonly code: string }
export class PasswordAccountNotShownError extends PasswordToldError {
  readonly code = WINDOW_ACCOUNT_NOT_SHOWN
  constructor() { super('该账号不在前台：请先在这台电脑的咕咕里切换到这个账号，再用它的密码。') }
}

/** Nothing answered for the vault: the computer is off, Gugu is closed there, or it shows another account. */
export const PASSWORD_DESKTOP_AWAY = 'PASSWORD_DESKTOP_AWAY'
export class PasswordDesktopAwayError extends PasswordToldError {
  readonly code = 'unavailable'
  constructor() { super('No computer that keeps the passwords of this account answered. Ask the person to open Gugu on that computer, signed in to this account, and then try again.') }
}

// The same id shapes the vault's audit accepts: a malformed one must be refused here, never fail an audit write.
const remoteCallerSchema = z.strictObject({ deviceId: z.string().uuid(), sessionId: z.string().uuid(), agentId: z.string().uuid(),
  agentName: z.string().max(200), sessionTitle: z.string().max(500) })
export type RemoteCaller = z.infer<typeof remoteCallerSchema>
const fields = z.array(z.strictObject({ name: z.string().trim().min(1).max(200), value: z.string().max(65536).optional(), secret: z.boolean().optional() })).max(64)
export const remoteOpSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list'), caller: remoteCallerSchema }),
  z.strictObject({ op: z.literal('request'), caller: remoteCallerSchema, credentialId: z.string().uuid(), origin: z.string().url() }),
  z.strictObject({ op: z.literal('status'), caller: remoteCallerSchema, requestId: z.string().uuid() }),
  z.strictObject({ op: z.literal('release'), caller: remoteCallerSchema, requestId: z.string().uuid(), serverKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) }),
  z.strictObject({ op: z.literal('save'), caller: remoteCallerSchema, origin: z.string().url(), credentialId: z.string().uuid().optional(), name: z.string().max(200).optional(),
    account: z.string().max(4096).optional(), accountSecret: z.boolean().optional(), password: z.string().max(65536).optional(), fields: fields.optional() }),
  z.strictObject({ op: z.literal('saveStatus'), caller: remoteCallerSchema, requestId: z.string().uuid() }),
  /** The person turned the request down where the server asked (its session's Ask): this caller's fill or save only. */
  z.strictObject({ op: z.literal('reject'), caller: remoteCallerSchema, requestId: z.string().uuid() }),
])
export type RemoteOp = z.infer<typeof remoteOpSchema>
/** password_fill for an Agent of this computer's account process: its tab is in the window, which fills it in there. Taken over
 * the window's own link only, so it is not one of the operations above: no other machine can ask for it. */
export const windowFillSchema = z.strictObject({ op: z.literal('fill'), caller: remoteCallerSchema, toolScope: z.string().min(1).max(100),
  credentialId: z.string().uuid().optional(), browserId: z.string().min(1).optional(), url: z.string().url(), fill: z.array(fillEntrySchema).min(1).max(16) })
export type WindowFill = z.infer<typeof windowFillSchema>
/** What an Agent asks password_run for. */
export const runArguments = z.object({ name: z.string().trim().min(1).max(40), description: z.string().trim().min(1).max(120), command: z.string().trim().min(1).max(4000), cwd: z.string().min(1).max(4096),
  secrets: z.array(z.object({ env: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/), credentialId: z.string().uuid(), field: z.string().trim().max(200).optional() }).strict()).min(1).max(8) }).strict()
/** password_run for an Agent of this computer's account process: the command runs in the window (account-runs.ts). Over the
 * window's own link only, for the same reason. `runResult` is answered when the request ends. */
const runCall = { caller: remoteCallerSchema, requestId: z.string().uuid() }
export const windowRunSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('run'), ...runCall, toolScope: z.string().min(1).max(100), ...runArguments.shape }),
  z.strictObject({ op: z.literal('runResult'), ...runCall }),
  z.strictObject({ op: z.literal('runEnd'), ...runCall, decision: z.enum(['rejected', 'invalidated']) }),
])
export type WindowRun = z.infer<typeof windowRunSchema>
/** The app's own use of the vault in the account's process (a connector's token, an App's saved credential): the calls of
 * `passwordVaultForHost`, one credential at a time. Over the window's own link only, as filling in is. */
export const windowHostSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('hostList'), site: z.string().min(1).max(253) }),
  z.strictObject({ op: z.literal('hostSecret'), credentialId: z.string().uuid(), site: z.string().min(1).max(260) }),
  z.strictObject({ op: z.literal('hostSave'), input: z.strictObject({ origin: z.string().url(), name: z.string().max(200), account: z.string().max(4096), password: z.string().max(65536) }),
    credentialId: z.string().uuid().optional() }),
  z.strictObject({ op: z.literal('hostRemove'), credentialId: z.string().uuid() }),
])
export type WindowHost = z.infer<typeof windowHostSchema>
/** What another machine of the account asked this computer's account process, passed on to the window as it came: `user` is who
 * that machine is signed in as. The window answers it as one that has the vault and its device RPC in one process. */
export const windowRelaySchema = z.strictObject({ rpc: z.enum([PASSWORD_AGENT_RPC, PASSWORD_SAVE_CARD_RPC]), user: z.string().uuid(), payload: z.unknown() })
export type WindowRelay = z.infer<typeof windowRelaySchema>
/** What the server opens: the one account and password, nothing else of the credential. */
export const releasedSchema = z.strictObject({ account: z.string(), password: z.string() })

/** This server's delivery key: one Ed25519 seed in the server's private home (0600), made on first use. */
export async function serverDeliveryKey(home: string): Promise<DeviceKeyPair> {
  const file = path.join(home, 'password-delivery-key')
  try {
    const seed = Buffer.from((await readFile(file, 'utf8')).trim(), 'base64')
    if (seed.length === 32) return await keyPairFromSeed(seed)
  } catch { /* none yet, or unreadable: make a new one */ }
  const pair = await createDeviceKeyPair()
  await mkdir(home, { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, pair.secretKey.toString('base64'), { mode: 0o600 })
  await chmod(temporary, 0o600)
  await rename(temporary, file)
  return pair
}
