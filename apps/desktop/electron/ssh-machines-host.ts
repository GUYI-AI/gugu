// The machines this desktop added over SSH and the remote tunnels, split out of main.ts: the shared SSH connections,
// the device links, the tunnel IPC, and the install and uninstall IPC. main.ts calls installSshMachines exactly where
// this code used to stand, so every listener, IPC handler and log line still happens at the same point of its load.
import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'path'
import {
  listDevices,
  readDeviceRuntimeOwner,
  type DeviceTableClient,
  type RuntimeAuth,
  type RuntimeAuthProvider,
} from '@gugu/core'
import { REMOTE_TUNNEL_OPEN } from '@gugu/core/cloud/remoteTunnel'
import { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import { createLogger } from './lib/logger'
import { makeIdentityClient, supabase } from './supabase'
import type { DeviceActionsRuntime } from './device-actions/runtime'
import type { PushedRuntimeAuth } from './runtime-auth-provider'
import { desktopServerChannel } from './server/server-names'
import { findFrpc, frpcCandidates } from './server/frpc-runner'
import { createTunnelMachines, type TunnelMachines } from './server/tunnel-machines'
import { TUNNEL_MACHINES_CHANNELS, type TunnelWant } from '../shared/tunnel-machines'
import { registerServerSshInstallIpc } from './server/ssh-install/ipc'
import { registerServerSshUninstallIpc } from './server/ssh-uninstall-ipc'
import { registerSshLinkIpc } from './server/ssh-link-ipc'
import { openCloudDeviceRpcPipe } from './device-rpc-requester'
import { computerName, ensureGuguKey, guguKeyComment, guguKeyDir } from './server/ssh-key-install'
import {
  closeSshMasters,
  sshControlDir,
  configureSshControlScope,
  runSshInBackground,
  terminalControlPath,
  createMachineKeyInstaller,
  registerSshMachinesIpc,
  sshTargetOf,
  type SshMachineStore,
} from './server/ssh-machines'

/** What the block reads and writes in main.ts. The lets it writes stay declared there, so every reader sees them as before. */
interface SshMachinesDeps {
  /** main.ts `SERVER_MODE`. */
  serverMode: boolean
  /** main.ts `const sshMachineStore`: null in server mode. */
  sshMachineStore: SshMachineStore | null
  /** main.ts `let mainWindow`, created later. */
  mainWindow: () => BrowserWindow | null
  /** main.ts `let pushedHumanAuth`: undefined until the window has pushed who is signed in. */
  pushedHumanAuth: () => PushedRuntimeAuth
  desktopAuthProvider: () => RuntimeAuthProvider
  requireAuth: () => Promise<RuntimeAuth>
  deviceActionsRuntime: () => DeviceActionsRuntime
  /** Installs the shared cross-machine requester on first use. */
  crossMachine: () => unknown
  /** main.ts `let crossMachineRequester`, set by crossMachine(). */
  crossMachineRequester: () => ReturnType<typeof createDeviceRpcRequester> | null
  /** main.ts `let sshLinks`, read across main.ts. */
  setSshLinks: (links: ReturnType<typeof registerSshLinkIpc>) => void
  /** main.ts `let tunnelMachines`, read across main.ts. */
  tunnelMachines: () => TunnelMachines | null
  setTunnelMachines: (machines: TunnelMachines) => void
  /** main.ts `let closeTunnelMachines`, called by both shutdown paths. */
  setCloseTunnelMachines: (close: () => void) => void
}

/** Called once, at module load of main.ts, right after the auto-updater's switches. */
export function installSshMachines(deps: SshMachinesDeps): void {
  const {
    serverMode, sshMachineStore, mainWindow, pushedHumanAuth, desktopAuthProvider, requireAuth, deviceActionsRuntime,
    crossMachine, crossMachineRequester, setSshLinks, tunnelMachines, setTunnelMachines, setCloseTunnelMachines,
  } = deps
  // #6264「从桌面用 SSH 一步装好」(设置 → 设备 → 添加一台机器)。server 模式没有窗口、也没人在界面上点,不挂。
  // 装哪条通道跟这台桌面连的库走:连生产库装正式版,别的库装 Beta(❌ 跟 tier 走:开发构建的 tier 也是 production)。
  const serverChannel = desktopServerChannel()
  if (sshMachineStore) {
    // #6264 一台机器一条认证过的连接,咕咕开着就一直在(照 VS Code Remote-SSH):套接字按这个咕咕的数据目录分开,
    // 启动时收掉上次没正常退出留下的,退出时收掉自己的(见 ssh-machines.ts closeSshMasters)。
    configureSshControlScope(app.getPath('userData'))
    const leftoversClosed = new Promise<void>((resolve) => setImmediate(() => {
      const exits: Promise<void>[] = []
      closeSshMasters(undefined, (args) => void exits.push(runSshInBackground(args)))
      void Promise.all(exits).then(() => resolve())
    }))
    app.on('will-quit', () => closeSshMasters())
    // 桌面此刻登着的账号:映射只认同一个账号装上的机器(附件直传、卸载都按它挑机器)。
    const currentUserId = async () => {
      const auth = await desktopAuthProvider().getAuth().catch(() => null)
      return auth?.userId ?? null
    }
    // The links' owner: the window pushes who is signed in only once it has booted, so until then it is the account this
    // machine's device runtime last ran for (the links open at boot, below); signed out (pushed null) = none.
    const linkOwnerId = async () => pushedHumanAuth() === undefined ? readDeviceRuntimeOwner() : currentUserId()
    registerSshMachinesIpc({ ipcMain, getWindow: () => mainWindow(), store: sshMachineStore, currentUserId }) // #6264 远程 SSH 的机器:一切走设备连接(server/ssh-link.ts)
    if (REMOTE_TUNNEL_OPEN) {
      const tunnelLog = createLogger('server/tunnel')
      // 问 tunnel.open 只走咕咕云(要建的正是另一条路);一台机器一条频道,与窗口那条各订各的。
      const cloud = createDeviceRpcRequester({
        userId: async () => (await requireAuth()).userId,
        openPipe: async (deviceId, handlers) => openCloudDeviceRpcPipe({ supabase, deviceId, userId: async () => (await requireAuth()).userId, ...handlers }),
      })
      const machines = createTunnelMachines({
        currentUserId,
        callCloud: (deviceId, type, payload, timeoutMs) => cloud.call(deviceId, type, payload, { timeoutMs }),
        ensureKey: () => ensureGuguKey({ dir: guguKeyDir(app.getPath('userData')), comment: guguKeyComment(computerName()) }),
        frpcBinary: () => findFrpc(frpcCandidates({
          env: process.env,
          platform: process.platform,
          arch: process.arch,
          isPackaged: app.isPackaged,
          resourcesPath: process.resourcesPath,
          appPath: app.getAppPath(),
        })),
        // known_hosts 与 frpc 配置放共享连接那个目录(短、只有本用户进得去、路径没有空格);Windows 没有就放数据目录。
        stateDir: () => sshControlDir() ?? join(app.getPath('userData'), 'tunnel'),
        controlPath: terminalControlPath,
        log: (message, fields) => tunnelLog.info(fields ?? {}, message),
      })
      setTunnelMachines(machines)
      ipcMain.handle(TUNNEL_MACHINES_CHANNELS.want, (_event, list: unknown) => {
        const wants = Array.isArray(list)
          ? list.filter((w): w is TunnelWant => !!w && typeof (w as TunnelWant).deviceId === 'string' && typeof (w as TunnelWant).label === 'string')
          : []
        machines.want(wants)
        return machines.state()
      })
      ipcMain.handle(TUNNEL_MACHINES_CHANNELS.state, () => machines.state())
      machines.onChange((state) => {
        const window = mainWindow()
        if (window && !window.isDestroyed()) window.webContents.send(TUNNEL_MACHINES_CHANNELS.changed, state)
      })
      setCloseTunnelMachines(() => {
        machines.closeAll()
        cloud.closeAll()
      })
    }
    // #7199 第二步:设置 → 设备 → 这台电脑能做的事。
    deviceActionsRuntime().registerIpc(ipcMain, () => BrowserWindow.getAllWindows())
    const links = registerSshLinkIpc({
      ipcMain,
      getWindow: () => mainWindow(),
      store: sshMachineStore,
      currentUserId: linkOwnerId,
      installKey: createMachineKeyInstaller({
        store: sshMachineStore,
        keyDir: guguKeyDir(app.getPath('userData')),
        log: (message, detail) => createLogger('server').info(detail ?? {}, message),
      }),
      log: (message, fields) => createLogger('server/ssh-link').info(fields ?? {}, message),
      // 那台机器的 server 太旧、连不上:当场替它升级(与添加时装同一条通道);#6264 换成和这台桌面(按设备 id 报)匹配的那一版。
      upgradeChannel: serverChannel,
      readCapabilities: async deviceId => {
        const auth = await desktopAuthProvider().getAuth()
        if (!auth?.userId || !auth.accessToken) throw new Error('This desktop is not signed in')
        return (await listDevices(makeIdentityClient(auth.accessToken) as unknown as DeviceTableClient, auth.userId, { deviceIds: [deviceId] }))[0]?.capabilities ?? null
      },
      callUpdate: (...args) => {
        crossMachine()
        const requester = crossMachineRequester()
        if (!requester) throw new Error('The shared device requester is unavailable')
        return requester.call(...args)
      },
      ...(tunnelMachines() ? { tunnels: tunnelMachines()! } : {}),
    })
    setSshLinks(links)
    app.on('will-quit', () => links.closeAll())
    // @@@boot-links - the window asks for each machine's link only once it has booted (seconds in); open them now,
    // beside that boot, and its own open() takes the link already up (`links.open` reuses it). After the leftover
    // shared connections are closed, so a new link never rides one that is about to exit.
    void Promise.all([app.whenReady(), leftoversClosed]).then(async () => {
      const userId = await linkOwnerId()
      if (!userId) return
      for (const machine of sshMachineStore.list()) if (machine.ownerUserId === userId) void links.open(machine.deviceId)
    }).catch((error: unknown) => createLogger('server/ssh-link').warn({ error: String(error) }, 'ssh link: could not open the links at boot'))
    // 「设置 → 设备 → 从这台机器上卸载咕咕 server」:只对这台桌面用 SSH 装上的机器。
    registerServerSshUninstallIpc({
      ipcMain, getWindow: () => mainWindow(), store: sshMachineStore, currentUserId,
      changeRegistration: async (action, deviceId, userId, sessionId, signal) => {
        const auth = await desktopAuthProvider().getAuth()
        if (auth?.userId !== userId || !auth.accessToken) throw new Error('The desktop account changed during uninstall')
        const operation = action === 'revoke' ? 'revoke_server_device_session' : 'remove_uninstalled_server_device'
        const { data, error } = await makeIdentityClient(auth.accessToken).rpc(operation, {
          p_device_id: deviceId, p_session_id: sessionId,
        }).abortSignal(signal)
        if (error) {
          createLogger('server').warn({ action, code: error.code }, 'could not update the server registration during uninstall')
          throw error
        }
        if (await currentUserId() !== userId) throw new Error('The desktop account changed during uninstall')
        return data
      },
    })
  }
  if (!serverMode && sshMachineStore) {
    registerServerSshInstallIpc({
      getWindow: () => mainWindow(),
      getAuth: () => desktopAuthProvider().getAuth(),
      channel: serverChannel,
      rememberMachine: (machine) => sshMachineStore.remember(machine),
      keyDir: guguKeyDir(app.getPath('userData')),
      sharedControlPath: terminalControlPath,
      machineTarget: (deviceId) => {
        const machine = sshMachineStore.list().find((m) => m.deviceId === deviceId)
        return machine ? sshTargetOf(machine) : null
      },
    })
  }
}
