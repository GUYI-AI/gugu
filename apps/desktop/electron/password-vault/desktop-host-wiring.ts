import { app, powerMonitor, type BrowserWindow } from 'electron'
import type { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import type { CrossMachineSessions } from '../cross-machine-sessions'
import type { DeviceActionsRuntime } from '../device-actions/runtime'
import type { createAccountAuth } from '../foundation/account'
import { createLogger } from '../lib/logger'
import { subscribeDesktopOwnerBroadcast } from '../owned-agent-changes'
import { makeIdentityClient, supabase } from '../supabase'
import { createPasswordBetaPolicyReader } from './beta-policy-reader'
import { bindPasswordBetaAgent } from './beta-runtime-port'
import { callWindow } from '../server/window-calls'
import { deviceKind } from '../../shared/device-kind'
import { PASSWORD_AGENT_RPC, PASSWORD_WINDOW_CALL, PasswordAccountNotShownError } from './server-delivery'
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../foundation/server/attach-protocol'
import { passwordVaultOfWindow } from './window-relay'

type EmdashBridge = typeof import('../sessionpage/emdash-main-bridge')
type NativeHost = Parameters<EmdashBridge['installPasswordBetaHost']>[0]

interface PasswordVaultHostDeps {
  emdash: EmdashBridge
  getSessionpageAuth: ReturnType<typeof createAccountAuth>['sessionpageAuth']
  localDeviceId: () => Promise<string | null>
  crossMachine: () => CrossMachineSessions
  crossMachineRequester: () => ReturnType<typeof createDeviceRpcRequester> | null
  mainWindow: () => BrowserWindow | null
  SERVER_MODE: boolean
  desktopClosureBootReady: () => boolean
  isAccountSealed: (owner: string) => Promise<boolean>
  deviceActionsRuntime: () => DeviceActionsRuntime
  appPresence: { subscribe: (callback: (present: boolean) => void) => () => void }
  notify: NativeHost['notify']
}

export function installDesktopPasswordVaultHost(deps: PasswordVaultHostDeps): void {
  const {
    emdash, getSessionpageAuth, localDeviceId, crossMachine, crossMachineRequester, mainWindow,
    SERVER_MODE, desktopClosureBootReady, isAccountSealed, deviceActionsRuntime, appPresence, notify,
  } = deps
  if (process.env.GUGU_SERVER_MODE === '1') {
    // 「本机送」: no vault on a server; each password step asks the account's desktop (password-vault/server-agent.ts).
    const ownerId = async () => (await getSessionpageAuth())?.userId ?? null
    const thisDevice = async () => { const id = await localDeviceId(); if (!id) throw new Error('not registered'); return id }
    // The desktop's own account process (accounts in their own processes): the vault is the window's of this computer,
    // asked over its own link and for this account only (server-delivery.ts PASSWORD_WINDOW_CALL), never another desktop;
    // it also fills in the Agent's tabs, which are that window's.
    const thisWindow = deviceKind() === 'desktop'
    if (thisWindow) emdash.bindHostPasswordVault(passwordVaultOfWindow)
    bindPasswordBetaAgent(emdash.createServerPasswordAgent({
      ownerId,
      thisDevice,
      desktops: thisWindow ? async () => [await thisDevice()] : async () => (await crossMachine().listDeviceRows())
        .filter(row => row.kind === 'desktop' && !row.this_machine).sort((a, b) => Number(b.online) - Number(a.online)).map(row => row.device_id),
      call: thisWindow
        ? async (_deviceId, payload) => {
          try {
            return await callWindow(PASSWORD_WINDOW_CALL, payload) as { result?: unknown; error?: { code?: unknown } }
          } catch (error) {
            if ((error as { code?: unknown })?.code === WINDOW_ACCOUNT_NOT_SHOWN) throw new PasswordAccountNotShownError()
            throw error
          }
        }
        : async (deviceId, payload, signal) => {
          crossMachine()
          const requester = crossMachineRequester()
          if (!requester) throw new Error('device RPC requester is not ready')
          return requester.call(deviceId, PASSWORD_AGENT_RPC, payload, { timeoutMs: 20_000, signal })
        },
      describe: (ownerId, agentId, sessionId) => emdash.passwordRequestPresentation(ownerId, agentId, sessionId),
      deliver: (sessionId, requestId, status) => emdash.deliverPasswordBetaDecision(sessionId, requestId, status),
      deliverSave: (sessionId, requestId, status, credentialId) => emdash.deliverPasswordBetaSaveResult(sessionId, requestId, status, credentialId),
      runs: thisWindow ? { refusal: sessionId => emdash.passwordRunRefusal(sessionId), deliver: (result, output) => emdash.deliverPasswordRunResult(result, output),
        onSessionGone: listener => emdash.onSessionGone(listener) } : null,
      home: () => app.getPath('userData'),
      privateLogin: thisWindow ? null : (sessionId, input) => emdash.serverSessionPrivateLogin(sessionId, input),
    }))
    return
  }
  emdash.installPasswordBetaHost({
    window: mainWindow,
    account: async () => {
      const owner = (await getSessionpageAuth())?.userId ?? null
      return owner && !SERVER_MODE && desktopClosureBootReady() && await isAccountSealed(owner) ? null : owner
    },
    device: localDeviceId,
    deliver: (sessionId, requestId, status) => emdash.deliverPasswordBetaDecision(sessionId, requestId, status),
    deliverSave: (sessionId, requestId, status, credentialId) => emdash.deliverPasswordBetaSaveResult(sessionId, requestId, status, credentialId),
    runCommand: (command, cwd, env, signal, started) => emdash.runPasswordCommand(command, cwd, env, signal, started),
    runRefusal: sessionId => emdash.passwordRunRefusal(sessionId),
    deliverRun: (result, output) => emdash.deliverPasswordRunResult(result, output),
    readPolicy: createPasswordBetaPolicyReader(getSessionpageAuth),
    verifyOwner: async (reason) => {
      const helper = deviceActionsRuntime().macHelper()
      if (!helper) throw new Error('mac helper unavailable')
      await helper.call('owner.verify', { reason }, { timeoutMs: 120_000 })
    },
    // #2481 vault sync: ciphertext and device keys only; the backend checks the signed-in owner of the device.
    rpc: async (name, args) => {
      const auth = await getSessionpageAuth()
      if (!auth) throw new Error('Not signed in')
      const { data, error } = await makeIdentityClient(auth.accessToken).rpc(name, args)
      if (error) throw error
      return data
    },
    presence: () => {
      const state = powerMonitor.getSystemIdleState(30)
      return state === 'active' || state === 'locked' ? state : 'idle'
    },
    notify,
    changes: (ownerId, changed) => subscribeDesktopOwnerBroadcast({ supabase,
      warn: message => createLogger('password-vault').warn({}, message),
      topic: `gugu:user:${ownerId}:events`, event: 'vault', said: 'Password vault', onChanged: changed }),
    atMachine: (listener) => {
      const stop = appPresence.subscribe(present => { if (present) listener() })
      powerMonitor.on('unlock-screen', listener)
      return () => { stop(); powerMonitor.removeListener('unlock-screen', listener) }
    },
  })
  bindPasswordBetaAgent(emdash.passwordBetaAgent)
}
