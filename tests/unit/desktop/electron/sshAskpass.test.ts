import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startAskpass } from '../../../../apps/desktop/electron/server/ssh-askpass'

const platform = process.platform
const dirs: string[] = []

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('startAskpass on Windows', () => {
  // Windows 的 ssh 读不对带中文的全路径(见 ssh-askpass.ts)。
  it('names the helper in ASCII and finds it through PATH, so a Chinese user folder still works', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '张三-'))
    dirs.push(dir)
    Object.defineProperty(process, 'platform', { value: 'win32' })
    // 命名管道只在 Windows 上开得出来;这里只看交给 ssh 的环境。
    vi.spyOn(net, 'createServer').mockReturnValue({
      once: () => undefined,
      listen: (_path: string, done: () => void) => done(),
      close: (done: () => void) => done(),
    } as unknown as net.Server)

    const askpass = await startAskpass({ dir, nodeExecutable: 'node', handler: async () => null })

    const name = askpass.env.SSH_ASKPASS!
    expect(name).toMatch(/^gugu-askpass-[0-9a-f]{16}\.cmd$/)
    expect(fs.existsSync(path.join(dir, name))).toBe(true)
    const pathKey = Object.keys(askpass.env).filter((key) => key.toUpperCase() === 'PATH')
    expect(pathKey).toHaveLength(1)
    expect(askpass.env[pathKey[0]!]).toBe(`${dir};${process.env[pathKey[0]!]}`)
    await askpass.close()
  })
})
