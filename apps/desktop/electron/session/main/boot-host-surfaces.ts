import { app, BrowserWindow, MessageChannelMain, type IpcMain } from 'electron'
import { setRemotePaneOpener, setRemoteSessionViewers } from '@main/core/sessions/session-orchestration'
import { sharedRemotePaneRoute } from '@main/core/session-timeline/remote-pane'
import { composeHostIpc, createElectronHostIpc, type HostIpcMain } from '@main/lib/host-ipc'
import { withRpcLogging } from '@main/lib/rpc-logging'
import { rpcRouter } from '@main/rpc'
import { registerRPCRouter } from '@shared/lib/ipc/rpc'
import { maybeStartDevWsHost } from './boot-optional-work'
import type { SessionHostBootOptions } from './boot-prepare'
import { installDevicePaneRelay } from './host-ws/device-pane-relay'
import { installDeviceSessionHost } from './host-ws/device-session-host'

export async function bootEmbeddedSessionHostSurfaces(
  ipcMain: IpcMain,
  headless: boolean,
  bootSessionHostCore: (options: SessionHostBootOptions) => Promise<void>,
): Promise<void> {
  // #6264 The server has no renderer. Desktops also mirror their local panes to remote viewers.
  if (headless) setRemotePaneOpener(sharedRemotePaneRoute())
  else setRemoteSessionViewers(sharedRemotePaneRoute())
  const electronIpc = createElectronHostIpc({ ipcMain, BrowserWindow, MessageChannelMain })
  // @@@task-web-host: installed builds cannot open the development browser transport.
  // The web dev entry has its own headless host and does not depend on this setting.
  const devWs = await maybeStartDevWsHost()
  // #6264: devices use the same router as the local window.
  const deviceHost = installDeviceSessionHost({ appVersion: () => app.getVersion() })
  // Track the devices watching local sessions so idle reclaim leaves those sessions alone.
  installDevicePaneRelay(deviceHost, sharedRemotePaneRoute())
  await bootSessionHostCore({
    hostIpc: composeHostIpc(devWs ? [electronIpc, deviceHost, devWs] : [electronIpc, deviceHost]),
    browserFeatures: true,
  })
}

export function registerEmbeddedSessionHostRpc(ipcMain: HostIpcMain): void {
  registerRPCRouter(rpcRouter, app.isPackaged ? ipcMain : withRpcLogging(ipcMain))
}
