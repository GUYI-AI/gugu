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

// Windows 那一套(见 ssh-askpass.ts)里与系统无关的部分:交给 ssh 的环境,和照它起的 askpass 进程拿到什么。
describe('startAskpass on Windows', () => {
  it('runs our own program by name with the script preloaded, and passes on the whole question', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '张三-'))
    dirs.push(dir)
    const asked: string[] = []
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const askpass = await startAskpass({
      dir,
      nodeExecutable: process.execPath,
      handler: async ({ prompt }) => {
        asked.push(prompt)
        return 'yes'
      },
    })
    Object.defineProperty(process, 'platform', { value: platform })

    expect(askpass.env.SSH_ASKPASS).toBe(path.basename(process.execPath))
    const pathKey = Object.keys(askpass.env).find((key) => key.toUpperCase() === 'PATH')!
    expect(askpass.env[pathKey]!.startsWith(`${path.dirname(process.execPath)};`)).toBe(true)
    expect(askpass.env.NoDefaultCurrentDirectoryInExePath).toBe('1')
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.cmd'))).toEqual([])

    // ssh 就这么起它:程序 + 整句提问一个参数。提问有好几行,一行不能少。
    const question = "The authenticity of host 'a/b' can't be established.\nED25519 key fingerprint is SHA256:x/y+z.\nAre you sure (yes/no)? "
    const child = spawn(process.execPath, [question], { env: { ...process.env, ...askpass.env } })
    let stdout = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    const code = await new Promise((resolve) => child.on('close', resolve))

    expect({ code, stdout, asked }).toEqual({ code: 0, stdout: 'yes\n', asked: [question] })
    await askpass.close()
  })
})
