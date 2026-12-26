import { execFile } from '@gugu/core/local/childProcess'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { getConfiguredTmuxSocketLabel, tmuxExecArgs } from './tmux-session-name'
import { isProcessGroupAliveReal, killWindowsProcessTreeReal } from '../../../../foundation/enginePidReap'
import { ensurePrivateSocketDir } from '../../utils/private-socket-dir'

const execFileAsync = promisify(execFile)

export const BACKEND_SESSION_PREFIX = 'gugubk-'

export type TmuxBackendDeps = {
  /** 跑一条 tmux 命令(已含 `-L`),回 stdout。 */
  tmux: (args: string[]) => Promise<string>
  /** 挂不挂 session-closed 钩子:只在咕咕自己的 tmux 服务器(有套接字标签)上挂,❌ 动用户自己的 tmux。 */
  ownServer: () => boolean
  isPidAlive: (pid: number) => boolean
  isGroupAlive: (pgid: number) => boolean
  signalGroup: (pgid: number, signal: NodeJS.Signals) => void
  scratchDir: () => string
  sleep: (ms: number) => Promise<void>
}

export const defaultTmuxBackendDeps: TmuxBackendDeps = {
  tmux: async (args) => {
    const { command, args: full } = tmuxExecArgs({ supportsLocalSpawn: true }, args)
    return (await execFileAsync(command, full, { timeout: 10_000 })).stdout
  },
  ownServer: () => Boolean(getConfiguredTmuxSocketLabel()),
  isPidAlive: (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
  },
  isGroupAlive: isProcessGroupAliveReal,
  signalGroup: (pgid, signal) => {
    try {
      // Windows has no process groups: a negative pid is only ever "no such process" there.
      if (process.platform === 'win32') {
        if (signal !== 'SIGHUP') killWindowsProcessTreeReal(pgid)
      } else process.kill(-pgid, signal)
    } catch (error) {
      if (isProcessGroupAliveReal(pgid)) throw error
    }
  },
  scratchDir: () => {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 'x'
    const dir = join(tmpdir(), `gugu-bk-${uid}`)
    if (!ensurePrivateSocketDir(dir)) throw new Error(`tmux backend: private scratch dir ${dir} is not usable`)
    return dir
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}
