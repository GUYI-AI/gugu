import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startAskpass } from '../../../../apps/desktop/electron/server/ssh-askpass'

const platform = process.platform
const dirs: string[] = []

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function onWindows(sshVersion: string, asked: string[] = [], nodeExecutable = process.execPath) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '张三-'))
  dirs.push(dir)
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    const askpass = await startAskpass({
      dir,
      nodeExecutable,
      sshVersion: async () => sshVersion,
      handler: async ({ prompt }) => {
        asked.push(prompt)
        return 'yes'
      },
    })
    return { dir, askpass }
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
}

const WINDOWS_SSH = 'OpenSSH_for_Windows_8.1p1, LibreSSL 3.0.2\r\n'

// Windows 那一套(见 ssh-askpass.ts)里与系统无关的部分:交给 ssh 的环境,和照它起的 askpass 进程拿到什么。
describe('startAskpass on Windows', () => {
  it('runs our own program by name, with the script preloaded and no .cmd file', async () => {
    const { dir, askpass } = await onWindows(WINDOWS_SSH)
    expect(askpass.env.SSH_ASKPASS).toBe(`${path.basename(process.execPath)} askpass`)
    const pathKey = Object.keys(askpass.env).find((key) => key.toUpperCase() === 'PATH')!
    expect(askpass.env[pathKey]!.startsWith(`${path.dirname(process.execPath)};`)).toBe(true)
    expect(askpass.env.NoDefaultCurrentDirectoryInExePath).toBe('1')
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.cmd'))).toEqual([])
    await askpass.close()
  })

  // The host key question has several lines; the others read like something node itself takes on its command line.
  it.each([
    "The authenticity of host 'a/b' can't be established.\nED25519 key fingerprint is SHA256:x/y+z.\nAre you sure (yes/no)? ",
    '--version',
    'inspect',
    '-',
  ])('passes the whole question on as written: %j', async (question) => {
    const asked: string[] = []
    const { askpass } = await onWindows(WINDOWS_SSH, asked)
    // Windows' own ssh starts SSH_ASKPASS as "program, what follows .exe, question".
    const [, ...fixed] = askpass.env.SSH_ASKPASS!.split(' ')
    const child = spawn(process.execPath, [...fixed, question], { env: { ...process.env, ...askpass.env } })
    let stdout = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    const code = await new Promise((resolve) => child.on('close', resolve))

    expect({ code, stdout, asked }).toEqual({ code: 0, stdout: 'yes\n', asked: [question] })
    await askpass.close()
  })

  it('asks with no text when ssh passes no question, as the ssh before 8.1 does', async () => {
    const asked: string[] = []
    const { askpass } = await onWindows('OpenSSH_for_Windows_8.0p1, LibreSSL 2.6.5\r\n', asked)
    const [, ...fixed] = askpass.env.SSH_ASKPASS!.split(' ')
    const child = spawn(process.execPath, fixed, { env: { ...process.env, ...askpass.env } })
    const code = await new Promise((resolve) => child.on('close', resolve))

    expect({ code, asked }).toEqual({ code: 0, asked: [''] })
    await askpass.close()
  })

  it('gives Windows\' ssh 7.7 the full path, quoted, since it does not look a name up on PATH', async () => {
    const installed = 'C:/Program Files/Gugu/Gugu.exe'
    const { askpass } = await onWindows('OpenSSH_for_Windows_7.7p1, LibreSSL 2.6.4\r\n', [], installed)
    expect(askpass.env.SSH_ASKPASS).toBe(`"${installed}" askpass`)
    await askpass.close()
  })

  it('gives Git\'s ssh the program name alone, and refuses one too old to mark whose words it asks', async () => {
    const { askpass } = await onWindows('OpenSSH_9.9p1, OpenSSL 3.2.4\n')
    expect(askpass.env.SSH_ASKPASS).toBe(path.basename(process.execPath))
    await askpass.close()
    await expect(onWindows('OpenSSH_8.4p1, OpenSSL 1.1.1k\n')).rejects.toThrow('8.5 or newer')
  })
})
