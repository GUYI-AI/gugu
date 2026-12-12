import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as failureLog from '../../../../apps/desktop/electron/installer-failure-log'
import { configureAutoUpdater } from '../../../../apps/desktop/electron/update-host'

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => process.env.APPDATA } }))
vi.mock('electron-updater', () => ({ autoUpdater: {} }))
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn() }) }))

const { installerFailureLogPath, reportInstallerFailures, unreportedInstallerFailures } = failureLog
let dir: string | null = null
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

const line = (n: number) => JSON.stringify({ time: `2026-11-16T08:22:${String(n).padStart(2, '0')}Z`, phase: 'commit', error: `denied ${n}` })

describe('installer failure log', () => {
  it('is named after the executable, the same name the installer helper derives', () => {
    expect(installerFailureLogPath('C:\\Users\\A\\AppData\\Local', 'C:\\Program Files\\gugu-beta\\gugu-beta.exe'))
      .toBe(win32.join('C:\\Users\\A\\AppData\\Local', 'gugu', 'installer', 'gugu-beta.log'))
  })

  it('reports only the current Windows user’s failures, once per user on the same channel', () => {
    const root = mkdtempSync(join(tmpdir(), 'gugu-installer-users-'))
    dir = root
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubEnv('ProgramData', 'C:\\ProgramData')
    const exe = win32.basename(process.execPath, win32.extname(process.execPath))
    const shared = join(root, 'ProgramData', 'gugu', 'installer')
    mkdirSync(shared, { recursive: true })
    writeFileSync(join(shared, `${exe}.log`), line(0))
    // Map the Windows drive to the fixture root even on Linux.
    vi.spyOn(failureLog, 'reportInstallerFailures').mockImplementation(opts =>
      reportInstallerFailures({ ...opts, logPath: join(root, ...opts.logPath.split('\\').slice(1)) }))
    const { reportInstallerFailuresOnce, updaterLogger } = configureAutoUpdater({ tier: 'beta' })
    for (const i of [1, 2]) {
      const local = `C:\\Users\\User ${i}\\AppData\\Local`
      const profile = join(root, 'Users', `User ${i}`, 'AppData')
      const folder = join(profile, 'Local', 'gugu', 'installer')
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, `${exe}.log`), line(i))
      vi.stubEnv('LOCALAPPDATA', local)
      vi.stubEnv('APPDATA', profile)
      reportInstallerFailuresOnce()
      reportInstallerFailuresOnce()
      expect(updaterLogger.error).toHaveBeenCalledTimes(i)
      expect(updaterLogger.error).toHaveBeenLastCalledWith({ entry: JSON.parse(line(i)) }, expect.any(String))
    }
    vi.stubEnv('LOCALAPPDATA', undefined)
    reportInstallerFailuresOnce()
    expect(updaterLogger.error).toHaveBeenCalledTimes(2)
  })

  it('reports only lines after the last reported one, without comparing clocks', () => {
    expect(unreportedInstallerFailures([line(1), line(2), ''], null)).toEqual([line(1), line(2)])
    expect(unreportedInstallerFailures([line(1), line(2), line(3)], line(2))).toEqual([line(3)])
    expect(unreportedInstallerFailures([line(1), line(2)], line(2))).toEqual([])
    // The reported line fell off the installer's 50-line cap: what is left is all newer.
    expect(unreportedInstallerFailures([line(7), line(8)], line(2))).toEqual([line(7), line(8)])
  })

  it('copies each new failure into the app log once', () => {
    dir = mkdtempSync(join(tmpdir(), 'gugu-installer-log-'))
    const logPath = join(dir, 'gugu-beta.log')
    const seenPath = join(dir, 'seen')
    const reported: unknown[] = []
    const report = (entry: unknown) => { reported.push(entry) }

    expect(reportInstallerFailures({ logPath, seenPath, report })).toBe(0)
    writeFileSync(logPath, `${line(1)}\r\n${line(2)}\r\n`)
    expect(reportInstallerFailures({ logPath, seenPath, report })).toBe(2)
    expect(reported).toEqual([JSON.parse(line(1)), JSON.parse(line(2))])
    expect(reportInstallerFailures({ logPath, seenPath, report })).toBe(0)

    writeFileSync(logPath, `${line(1)}\r\n${line(2)}\r\nnot json\r\n`)
    expect(reportInstallerFailures({ logPath, seenPath, report })).toBe(1)
    expect(reported.at(-1)).toBe('not json')
    expect(readFileSync(seenPath, 'utf8')).toBe('not json')
  })
})
