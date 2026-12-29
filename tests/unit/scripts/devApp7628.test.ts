import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = path.resolve(import.meta.dirname, '../../../scripts/dev/dev-app.sh')
const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

// 运行真实入口，以仪器替换 pnpm，检查最终子进程环境；不启动桌面或触碰日用实例。
function fixture(name = 'gugu') {
  const root = mkdtempSync(path.join(tmpdir(), 'gugu-dev-app-'))
  roots.push(root)
  execFileSync('git', ['init', '--quiet', root])
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name }))
  const bin = path.join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'pnpm'), `#!/usr/bin/env node
const fs = require('node:fs')
fs.writeFileSync(process.env.GUGU_LAUNCH_CAPTURE, JSON.stringify({
  args: process.argv.slice(2), home: process.env.GUGU_HOME,
  userData: process.env.GUGU_USER_DATA_DIR, electronAsNode: process.env.ELECTRON_RUN_AS_NODE,
  account: process.env.GUGU_SERVER_ACCOUNT, hostData: process.env.GUGU_TASK_HOST_USER_DATA
}))
fs.appendFileSync(process.env.GUGU_LAUNCH_CAPTURE + '.runs', 'run\\n')
const runs = fs.readFileSync(process.env.GUGU_LAUNCH_CAPTURE + '.runs', 'utf8').split('run').length - 1
if (runs <= Number(process.env.GUGU_STUB_RELAUNCHES || 0)) {
  fs.writeFileSync(process.env.GUGU_DEV_RELAUNCH_FILE, '')
  process.exit(0)
}
process.exit(Number(process.env.GUGU_STUB_EXIT || 0))
`, { mode: 0o755 })
  const capture = path.join(root, 'capture.json')
  return {
    run(args: string[] = [], extra: Record<string, string> = {}) {
      return spawnSync('bash', [script, ...args], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          GUGU_DB_TARGET: 'local',
          GUGU_HOME: '/daily/home',
          GUGU_USER_DATA_DIR: '/daily/user-data',
          ELECTRON_RUN_AS_NODE: '1',
          GUGU_DEV_HOME: '',
          GUGU_DEV_USER_DATA_DIR: '',
          GUGU_DEV_LOG: path.join(root, 'dev.log'),
          GUGU_LAUNCH_CAPTURE: capture,
          ...extra,
        },
      })
    },
    runs: () => readFileSync(`${capture}.runs`, 'utf8').trim().split('\n').length,
    captured: () => JSON.parse(readFileSync(capture, 'utf8')) as {
      args: string[]; home: string; userData: string; electronAsNode?: string
    },
  }
}

describe('public development entry point', () => {
  it('overrides inherited daily paths in the launched process and propagates failure', () => {
    const rig = fixture()
    expect(rig.run([], { GUGU_STUB_EXIT: '7' }).status).toBe(7)
    const child = rig.captured()
    expect(child.args).toEqual(['dev'])
    expect(child.home).toMatch(/\.gugu-dev-[a-f0-9]{8}\/home$/)
    expect(child.userData).toMatch(/\.gugu-dev-[a-f0-9]{8}\/user-data$/)
    expect(child.home).not.toBe('/daily/home')
    expect(child.userData).not.toBe('/daily/user-data')
    expect(child.electronAsNode).toBeUndefined()
  })

  it('starts again when the app asks to relaunch, then keeps the last exit code', () => {
    const rig = fixture()
    expect(rig.run([], { GUGU_STUB_RELAUNCHES: '2', GUGU_STUB_EXIT: '7' }).status).toBe(7)
    expect(rig.runs()).toBe(3)
  })

  it('does not start again after an ordinary exit', () => {
    const rig = fixture()
    expect(rig.run().status).toBe(0)
    expect(rig.runs()).toBe(1)
  })

  it('uses explicit development overrides for the web entry point', () => {
    const rig = fixture()
    expect(rig.run(['--web'], {
      GUGU_DEV_HOME: '/isolated/home', GUGU_DEV_USER_DATA_DIR: '/isolated/user-data',
    }).status).toBe(0)
    expect(rig.captured()).toEqual({
      args: ['dev:web'], home: '/isolated/home', userData: '/isolated/user-data',
    })
  })

  it('starts the web host without an inherited account or session directory', () => {
    const rig = fixture()
    expect(rig.run(['--web'], {
      GUGU_SERVER_ACCOUNT: 'A', GUGU_TASK_HOST_USER_DATA: '/daily/user-data/accounts/A',
    }).status).toBe(0)
    const child = rig.captured()
    expect(child).not.toHaveProperty('account')
    expect(child).not.toHaveProperty('hostData')
  })

  it('rejects other repositories before launching pnpm', () => {
    const result = fixture('other-project').run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('当前 checkout 不是 Gugu')
  })
})
