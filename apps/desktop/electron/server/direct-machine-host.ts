import { app } from 'electron'
import type { RuntimeAuthProvider } from '@gugu/core'
import { createLogger } from '../lib/logger'
import type { setDirectTerminalResolver } from '../sessionpage/emdash-main-bridge'
import { guguKeyDir } from './ssh-key-install'
import { createDirectTerminalResolver, createMachineKeyInstaller, type SshMachineStore } from './ssh-machines'
import type { TunnelMachines } from './tunnel-machines'

/**
 * How this computer reaches another machine directly (#6264: over SSH, or a remote tunnel's shared connection). The web
 * pages and ports of that machine are forwarded in the process with the window (account-process-routes.ts, `remotePorts`),
 * which also holds those connections: so it is installed there, whichever process holds the sessions.
 */
export function installDirectMachines({ emdash, sshMachineStore, desktopAuthProvider, tunnelMachines }: {
  emdash: { setDirectTerminalResolver: typeof setDirectTerminalResolver }
  /** Null in a process without a window. */
  sshMachineStore: SshMachineStore | null
  desktopAuthProvider: () => RuntimeAuthProvider
  tunnelMachines: TunnelMachines | null
}): void {
  if (!sshMachineStore) return
  emdash.setDirectTerminalResolver(createDirectTerminalResolver({
    store: sshMachineStore,
    currentUserId: async () => (await desktopAuthProvider().getAuth().catch(() => null))?.userId ?? null,
    // 开不出 askpass 时 ssh 退回在终端里自己问;记一笔,不挡终端。
    onAskpassError: (err: unknown) => createLogger('server').warn({ err }, '直连终端的 askpass 开不出来 —— ssh 会在终端里自己问密码'),
    // #6264「下次免密」:密码登上之后替人装咕咕的钥匙(钥匙在咕咕数据目录里,❌ 碰 ~/.ssh)。
    installKey: createMachineKeyInstaller({
      store: sshMachineStore,
      keyDir: guguKeyDir(app.getPath('userData')),
      log: (message, detail) => createLogger('server').info(detail ?? {}, message),
    }),
    // 远程隧道连通了的机器:浏览器 / 端口的转发骑在它那条共享连接上。
    ...(tunnelMachines ? { tunnels: tunnelMachines } : {}),
  }))
}
