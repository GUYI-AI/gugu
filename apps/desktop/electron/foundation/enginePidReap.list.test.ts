import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ exec: vi.fn(), readdir: vi.fn(), readFile: vi.fn() }))
vi.mock('@gugu/core/local/childProcess', async (original) => {
  const { promisify } = await import('node:util')
  const execFile = Object.assign(() => { throw new Error('callback form unused') }, { [promisify.custom]: mocks.exec })
  return { ...(await original<typeof import('@gugu/core/local/childProcess')>()), execFile, windowsSystemProgram: (relative: string) => 'C:\\Windows\\System32\\' + relative }
})
vi.mock('node:fs/promises', async (original) => ({ ...(await original<typeof import('node:fs/promises')>()), readdir: mocks.readdir, readFile: mocks.readFile }))

const { listLiveProcesses } = await import('./enginePidReap')
const errno = (code: string) => Object.assign(new Error(code), { code })

beforeEach(() => { mocks.exec.mockReset(); mocks.readdir.mockReset(); mocks.readFile.mockReset() })

describe('listLiveProcesses', () => {
  it('macOS: parses ps -ww rows, keeps spaces inside the command, and bounds the read', async () => {
    mocks.exec.mockResolvedValue({ stdout: '    1     0 /sbin/launchd\n  812     1 /Users/a b/.gugu/agents/mise/data/installs/codex/1.0.0/bin/codex app-server\n\n', stderr: '' })
    expect(await listLiveProcesses('darwin')).toEqual([
      { pid: 1, ppid: 0, command: '/sbin/launchd' },
      { pid: 812, ppid: 1, command: '/Users/a b/.gugu/agents/mise/data/installs/codex/1.0.0/bin/codex app-server' },
    ])
    expect(mocks.exec).toHaveBeenCalledWith('ps', ['-ww', '-axo', 'pid=,ppid=,command='], expect.objectContaining({ timeout: 10_000, windowsHide: true }))
  })

  it('macOS: a failed or timed-out ps throws instead of reading as no processes', async () => {
    mocks.exec.mockRejectedValue(Object.assign(new Error('Command failed: ps'), { killed: true, signal: 'SIGTERM' }))
    await expect(listLiveProcesses('darwin')).rejects.toThrow('ps')
  })

  it('Windows: joins the executable path and command line, and bounds the read without a console window', async () => {
    mocks.exec.mockResolvedValue({ stdout: JSON.stringify([
      { ProcessId: 4, ParentProcessId: 0, ExecutablePath: null, CommandLine: null },
      { ProcessId: 900, ParentProcessId: 4, ExecutablePath: 'C:\\Users\\A\\.gugu\\codex.exe', CommandLine: '"C:\\Users\\A\\.gugu\\codex.exe" app-server' },
    ]), stderr: '' })
    expect(await listLiveProcesses('win32')).toEqual([
      { pid: 4, ppid: 0, command: '' },
      { pid: 900, ppid: 4, command: 'C:\\Users\\A\\.gugu\\codex.exe "C:\\Users\\A\\.gugu\\codex.exe" app-server' },
    ])
    const [program, args, options] = mocks.exec.mock.calls[0]!
    expect(program).toContain('powershell.exe')
    expect(args.at(-1)).toContain('-InputObject @(')
    expect(options).toEqual(expect.objectContaining({ timeout: 10_000, windowsHide: true }))
  })

  it('Windows: an answer that is not a list throws', async () => {
    mocks.exec.mockResolvedValue({ stdout: JSON.stringify({ ProcessId: 4, ParentProcessId: 0 }), stderr: '' })
    await expect(listLiveProcesses('win32')).rejects.toThrow('no process list')
  })

  it("Linux: skips processes that exited or that hidepid hides (another user's), and throws on anything else", async () => {
    mocks.readdir.mockResolvedValue(['1', '22', '33', 'self', 'sys'])
    const files: Record<string, string | Error> = {
      '/proc/1/cmdline': '/sbin/init\0splash\0', '/proc/1/stat': '1 (init (x)) S 0 1',
      '/proc/22/cmdline': errno('EACCES'), '/proc/22/stat': errno('EACCES'),
      '/proc/33/cmdline': errno('ENOENT'), '/proc/33/stat': errno('ENOENT'),
    }
    mocks.readFile.mockImplementation(async (file: string) => { const value = files[file]; if (value instanceof Error) throw value; return value })
    expect(await listLiveProcesses('linux')).toEqual([{ pid: 1, ppid: 0, command: '/sbin/init splash' }])
    files['/proc/22/cmdline'] = errno('EIO')
    await expect(listLiveProcesses('linux')).rejects.toThrow('EIO')
  })

  it('macOS environments: a second ps -E reading, matched by pid, while the command stays clean', async () => {
    mocks.exec.mockImplementation(async (_program: string, args: string[]) => ({ stdout: args[0] === '-E'
      ? '  700     1 pi HOME=/Users/a NODE_PATH=/v/1.0.0/node_modules\n  701     1 /usr/sbin/other\n'
      : '  700     1 pi\n  701     1 /usr/sbin/other\n  702     1 /bin/new\n', stderr: '' }))
    expect(await listLiveProcesses('darwin', { environment: true })).toEqual([
      { pid: 700, ppid: 1, command: 'pi', environment: 'pi HOME=/Users/a NODE_PATH=/v/1.0.0/node_modules' },
      { pid: 701, ppid: 1, command: '/usr/sbin/other', environment: '/usr/sbin/other' },
      { pid: 702, ppid: 1, command: '/bin/new', environment: '' },
    ])
    expect(mocks.exec).toHaveBeenCalledWith('ps', ['-E', '-ww', '-axo', 'pid=,ppid=,command='], expect.objectContaining({ timeout: 10_000 }))
  })

  it('without the option no environment is read at all', async () => {
    mocks.exec.mockResolvedValue({ stdout: '  1     0 /sbin/launchd\n', stderr: '' })
    expect(await listLiveProcesses('darwin')).toEqual([{ pid: 1, ppid: 0, command: '/sbin/launchd' }])
    expect(mocks.exec).toHaveBeenCalledTimes(1)
  })

  it("Linux environments: read from environ; another user's (EACCES) is empty, the process stays", async () => {
    mocks.readdir.mockResolvedValue(['5', '6'])
    const files: Record<string, string | Error> = {
      '/proc/5/cmdline': 'pi\0', '/proc/5/stat': '5 (pi) S 1 5', '/proc/5/environ': 'HOME=/h\0NODE_PATH=/v/1.0.0/node_modules\0',
      '/proc/6/cmdline': '/usr/sbin/cron\0', '/proc/6/stat': '6 (cron) S 1 6', '/proc/6/environ': errno('EACCES'),
    }
    mocks.readFile.mockImplementation(async (file: string) => { const value = files[file]; if (value instanceof Error) throw value; return value })
    expect(await listLiveProcesses('linux', { environment: true })).toEqual([
      { pid: 5, ppid: 1, command: 'pi', environment: 'HOME=/h\nNODE_PATH=/v/1.0.0/node_modules\n' },
      { pid: 6, ppid: 1, command: '/usr/sbin/cron', environment: '' },
    ])
    expect(await listLiveProcesses('linux')).toEqual([{ pid: 5, ppid: 1, command: 'pi' }, { pid: 6, ppid: 1, command: '/usr/sbin/cron' }])
  })
})
