// The machines this desktop added over SSH and the remote tunnels, split out of main.ts: the shared SSH connections,
// the device links, the tunnel IPC, and the install and uninstall IPC. main.ts calls installSshMachines exactly where
// this code used to stand, so every listener, IPC handler and log line still happens at the same point of its load.
import { app, BrowserWindow, ipcMain } from 'electron'
import {
  listDevices,
  type DeviceTableClient,
  type RuntimeAuth,
} from '@gugu/core'
import { REMOTE_TUNNEL_OPEN } from '@gugu/core/cloud/remoteTunnel'
import { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import { createLogger } from './lib/logger'
import { makeIdentityClient, supabase } from './supabase'
import { createPagePictureAnswer, type PagePictures } from './page-picture-window'
import type { WindowDeviceActionsRuntime } from './device-actions/runtime'
import { answerWith, endFor } from './foundation/server/window-calls'
import type { WindowAnswers } from './server/window-capabilities'
import { desktopServerChannel } from './foundation/server-channel'
import { findFrpc, frpcCandidates } from './server/frpc-runner'
import { createTunnelMachines, type TunnelMachines } from './server/tunnel-machines'
import { TUNNEL_MACHINES_CHANNELS, type TunnelWant } from '../shared/tunnel-machines'
import { registerServerSshInstallIpc } from './server/ssh-install/ipc'
import { registerServerSshUninstallIpc } from './server/ssh-uninstall-ipc'
import { registerSshLinkIpc } from './server/ssh-link-ipc'
import { createTurnRelay, findTurnRelay } from './server/turn-relay'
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
import { dataPath } from '@gugu/core/local/state/localData'

/** What this process answers for itself, without the session module. */
type HostAnswers = Pick<WindowAnswers, 'deviceActions' | 'pagePicture'>

interface SshMachinesDeps {
  /** main.ts `SERVER_MODE`. */
  serverMode: boolean
  /** main.ts `const sshMachineStore`: null in server mode. */
  sshMachineStore: SshMachineStore | null
  state: {
    readonly mainWindow: BrowserWindow | null
    readonly crossMachineRequester: ReturnType<typeof createDeviceRpcRequester> | null
    sshLinks: ReturnType<typeof registerSshLinkIpc> | null
    tunnelMachines: TunnelMachines | null
    closeTunnelMachines: (() => void) | null
    /** The loaded session module: it answers this window's account process (window-calls.ts). */
    readonly emdashBridge: { windowAnswers: Omit<WindowAnswers, keyof HostAnswers>; emdashLookPicture(): ReturnType<PagePictures['look']> } | null
  }
  /** Resolves when the renderer first reports a signed-in or signed-out account. */
  rendererAccountKnown: Promise<void>
  readAuth: () => Promise<RuntimeAuth | null>
  requireAuth: () => Promise<RuntimeAuth>
  windowDeviceActions: () => WindowDeviceActionsRuntime
  /** Installs the shared cross-machine requester on first use. */
  crossMachine: () => unknown
  /** The signed-in account and its process's socket when `deviceId` is its device (ssh-link-ipc.ts); null: accounts run in the window. */
  localAccount: ((deviceId: string) => { accountId: string; socket: string } | null) | null
}

/** Called once, at module load of main.ts, right after the auto-updater's switches. */
export function installSshMachines(deps: SshMachinesDeps): void {
  const {
    serverMode, sshMachineStore, state, rendererAccountKnown, readAuth, requireAuth, windowDeviceActions, crossMachine, localAccount,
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
      const auth = await readAuth().catch(() => null)
      return auth?.userId ?? null
    }
    registerSshMachinesIpc({ ipcMain, getWindow: () => state.mainWindow, store: sshMachineStore, currentUserId }) // #6264 远程 SSH 的机器:一切走设备连接(server/ssh-link.ts)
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
        stateDir: () => sshControlDir() ?? dataPath(app.getPath('userData'), 'tunnel'),
        controlPath: terminalControlPath,
        log: (message, fields) => tunnelLog.info(fields ?? {}, message),
      })
      state.tunnelMachines = machines
      ipcMain.handle(TUNNEL_MACHINES_CHANNELS.want, (_event, list: unknown) => {
        const wants = Array.isArray(list)
          ? list.filter((w): w is TunnelWant => !!w && typeof (w as TunnelWant).deviceId === 'string' && typeof (w as TunnelWant).label === 'string')
          : []
        machines.want(wants)
        return machines.state()
      })
      ipcMain.handle(TUNNEL_MACHINES_CHANNELS.state, () => machines.state())
      machines.onChange((tunnelState) => {
        const window = state.mainWindow
        if (window && !window.isDestroyed()) window.webContents.send(TUNNEL_MACHINES_CHANNELS.changed, tunnelState)
      })
      state.closeTunnelMachines = () => {
        machines.closeAll()
        cloud.closeAll()
      }
    }
    // The pages an account process has drawn here, in hidden windows of this one (page-picture-window.ts).
    const pictures = async () => (await import('./html-render-preview')).pagePictures
    const pagePictureAnswers = createPagePictureAnswer({
      look: () => state.emdashBridge!.emdashLookPicture(),
      html: async (...asked) => (await pictures()).html(...asked),
      card: async (...asked) => (await pictures()).card(...asked),
    })
    const hostAnswers: HostAnswers = {
      deviceActions: { answer: (ask, account) => windowDeviceActions().accounts.answer(ask, account), gone: account => windowDeviceActions().accounts.accountGone(account) },
      pagePicture: { answer: pagePictureAnswers.answer, gone: pagePictureAnswers.accountGone },
    }
    // #7199 第二步:设置 → 本机控制。
    windowDeviceActions().registerIpc(ipcMain, () => BrowserWindow.getAllWindows())
    const links = registerSshLinkIpc({
      ipcMain,
      getWindow: () => state.mainWindow,
      store: sshMachineStore,
      currentUserId,
      installKey: createMachineKeyInstaller({
        store: sshMachineStore,
        keyDir: guguKeyDir(app.getPath('userData')),
        log: (message, detail) => createLogger('server').info(detail ?? {}, message),
      }),
      log: (message, fields) => createLogger('server/ssh-link').info(fields ?? {}, message),
      relay: createTurnRelay({
        binary: () => findTurnRelay({
          env: process.env,
          platform: process.platform,
          arch: process.arch,
          isPackaged: app.isPackaged,
          resourcesPath: process.resourcesPath,
          appPath: app.getAppPath(),
        }),
        log: (message, fields) => createLogger('server/turn-relay').info(fields ?? {}, message),
      }),
      // 那台机器的 server 太旧、连不上:当场替它升级(与添加时装同一条通道);#6264 换成和这台桌面(按设备 id 报)匹配的那一版。
      upgradeChannel: serverChannel,
      readCapabilities: async deviceId => {
        const auth = await readAuth()
        if (!auth?.userId || !auth.accessToken) throw new Error('This desktop is not signed in')
        return (await listDevices(makeIdentityClient(auth.accessToken) as unknown as DeviceTableClient, auth.userId, { deviceIds: [deviceId] }))[0]?.capabilities ?? null
      },
      callUpdate: (...args) => {
        crossMachine()
        const requester = state.crossMachineRequester
        if (!requester) throw new Error('The shared device requester is unavailable')
        return requester.call(...args)
      },
      ...(state.tunnelMachines ? { tunnels: state.tunnelMachines } : {}),
      ...(localAccount ? {
        localAccount,
        answerWindowCall: async (method: string, params: unknown, account: string) => {
          if (!state.emdashBridge && !Object.hasOwn(hostAnswers, method)) throw new Error('The session module is not loaded')
          return answerWith({ ...hostAnswers, ...state.emdashBridge?.windowAnswers }, method, params, account)
        },
        accountLinkLost: (account: string) => endFor({ ...hostAnswers, ...state.emdashBridge?.windowAnswers }, account),
      } : {}),
    })
    state.sshLinks = links
    app.on('will-quit', () => links.closeAll())
    // @@@boot-links - wait for the renderer's account and for leftover SSH masters to close.
    // The window's own open() can reuse the link once it starts.
    void Promise.all([app.whenReady(), leftoversClosed, rendererAccountKnown]).then(async () => {
      const userId = await currentUserId()
      if (!userId) return
      for (const machine of sshMachineStore.list()) if (machine.ownerUserId === userId) void links.open(machine.deviceId)
    }).catch((error: unknown) => createLogger('server/ssh-link').warn({ error: String(error) }, 'ssh link: could not open the links at boot'))
    // 「设置 → 设备 → 从这台机器上卸载咕咕 server」:只对这台桌面用 SSH 装上的机器。
    registerServerSshUninstallIpc({
      ipcMain, getWindow: () => state.mainWindow, store: sshMachineStore, currentUserId,
      changeRegistration: async (action, deviceId, userId, sessionId, signal) => {
        const auth = await readAuth()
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
      getWindow: () => state.mainWindow,
      getAuth: readAuth,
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
