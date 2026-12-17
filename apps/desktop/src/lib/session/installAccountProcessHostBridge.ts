// @@@account-process-bridge — desktop, accounts in their own processes (GUGU_ACCOUNT_PROCESS_MODE=1): every reader of
// the session host — the session page and the shell surfaces built on its stores (first run, market, agent cards) — reaches
// the signed-in account's process over the local link (account-process-host-bridge.ts). Installed once at renderer boot,
// before anything renders, so no reader ever falls back to the window's preload, which serves no sessions in this mode.
import { i18n } from '@/i18n'
import { createAccountProcessHostBridge } from '@/lib/session/account-process-host-bridge'
import { accountProcessHome } from '@/lib/devices/accountProcessHome'
import { openMachineSessionHostPipe } from '@/lib/remoteSessionHost'
import { sessionCoordinator } from '@/lib/sessionCoordinator'
import { SESSION_HOST_BRIDGE_KEY } from '@/session/renderer/lib/electron-api'

export function installAccountProcessHostBridge(): void {
  const electron = window.electronAPI
  if (!electron?.accountProcessMode) return
  const { bridge, client } = createAccountProcessHostBridge({
    window: electron,
    home: accountProcessHome,
    // The page holds the sign-in; until it has restored a saved one, who is signed in is not known yet.
    signedIn: {
      account: () => {
        const { status, session } = sessionCoordinator.getSnapshot()
        return status === 'boot-restoring' ? undefined : session?.user.id ?? null
      },
      subscribe: (listener) => sessionCoordinator.subscribe(listener),
    },
    openPipe: openMachineSessionHostPipe,
    messages: () => ({
      hostNotConnected: i18n.t('shell.taskFrame.hostNotConnected', { ns: 'main' }),
      hostConnectionLost: i18n.t('shell.taskFrame.hostConnectionLost', { ns: 'main' }),
      hostUnreachable: i18n.t('shell.taskFrame.hostUnreachable', { ns: 'main' }),
    }),
    deliverPortToPage: (channel, port) => window.postMessage({ kind: channel }, '*', [port]),
  })
  ;(window as unknown as Record<string, unknown>)[SESSION_HOST_BRIDGE_KEY] = bridge
  void client.connect().catch(() => undefined)
}
