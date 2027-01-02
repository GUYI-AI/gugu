/**
 * Opt in on an isolated Mac with GUGU_TEST_CUA_DRIVER. The fixture owns the only window we inspect.
 * Record every request at the driver boundary so even a refused or misdirected input fails this test.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createComputerSession } from '../../../../apps/desktop/electron/sessionpage/computer-commands'
import type { ComputerUse } from '../../../../apps/desktop/electron/sessionpage/computer-native'

vi.mock('electron', () => ({ webContents: {}, nativeImage: {}, BrowserWindow: {} }))
vi.mock('../../../../apps/desktop/electron/sessionpage/computer-tab-host', () => ({ bindComputerTabs: vi.fn() }))
vi.mock('@main/core/browser/leased-page-protocol', () => ({ leasePageProtocol: vi.fn() }))

const driver = process.env.GUGU_TEST_CUA_DRIVER
const fixtures = path.resolve(__dirname, '../../../fixtures/computer-use')
const front = () => execFileSync('lsappinfo', ['front']).toString().trim()
describe.skipIf(!driver || process.platform !== 'darwin')('inspecting a native window on a shared desktop', () => {
  let dir: string
  let log: string
  let controls: ChildProcess
  const sent: string[] = []
  const lifetime = new AbortController()
  let daemon: ChildProcess
  let client: Client
  let computer: ReturnType<typeof createComputerSession>
  let before: string

  async function js(code: string) {
    const run = await computer.run(code, 60_000, new AbortController().signal)
    return { text: run.output.map(part => ('text' in part ? part.text : '')).join('\n'), error: run.error }
  }
  async function ok(code: string) {
    const run = await js(code)
    expect(run.error).toBeFalsy()
    return run.text
  }
  const logged = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n') : [])
  const effect = (line: string | RegExp) => vi.waitFor(() => expect(logged()).toContainEqual(expect.stringMatching(line)), { timeout: 5000 })
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'gugu-cua-'))
    log = path.join(dir, 'controls.log')
    const bundle = path.join(dir, 'Controls.app/Contents')
    mkdirSync(path.join(bundle, 'MacOS'), { recursive: true })
    writeFileSync(path.join(bundle, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.gugu.controls</string><key>CFBundleName</key><string>Controls</string><key>CFBundleExecutable</key><string>Controls</string><key>CFBundlePackageType</key><string>APPL</string><key>NSHighResolutionCapable</key><true/></dict></plist>')
    execFileSync('swiftc', [path.join(fixtures, 'Controls.swift'), '-o', path.join(bundle, 'MacOS/Controls')])
    execFileSync('codesign', ['-f', '-s', '-', path.join(dir, 'Controls.app')])

    const socket = path.join(dir, 'd.sock')
    daemon = spawn(driver!, ['serve', '--embedded', '--socket', socket], { stdio: 'ignore' })
    await vi.waitFor(() => expect(existsSync(socket)).toBe(true), { timeout: 10_000 })
    client = new Client({ name: 'acceptance', version: '1' })
    await client.connect(new StdioClientTransport({ command: driver!, args: ['mcp', '--embedded', '--socket', socket], stderr: 'ignore' }))
    const use: ComputerUse = async (name, args) => {
      sent.push(name)
      if (!['list_apps', 'list_windows', 'get_window_state'].includes(name)) throw new Error('Unexpected native input')
      return await client.callTool({ name, arguments: args }) as Awaited<ReturnType<ComputerUse>>
    }
    computer = createComputerSession({ list: async () => [] } as never, use, lifetime.signal)
    mkdirSync(path.join(dir, 'files'))
    controls = spawn(path.join(bundle, 'MacOS/Controls'), [log, path.join(dir, 'files')], { stdio: 'ignore' })
    await effect('ready')
    before = front()
    const listing = await use('list_windows', { pid: controls.pid }, lifetime.signal)
    const windows = listing.structuredContent?.windows as { pid: number; window_id: number; title: string }[]
    const target = windows.find(row => row.pid === controls.pid && row.title === 'Controls')
    if (!target) throw new Error('Could not find the test window')
    await ok(`var app = await cua.getApp({ windowId: ${target.window_id} })`)
  }, 120_000)

  afterAll(async () => {
    lifetime.abort()
    controls?.kill()
    await client?.close()
    daemon?.kill()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  afterEach(() => expect(front()).toBe(before))

  it('reads the fixture without sending input', async () => {
    expect(await ok('await app.getAXState({disableDiffing:true})')).toContain('Controls')
    expect(await ok('String((await app.getScreenshot()).length > 0)')).toContain('true')
  })

  it.each([
    'click([42, 48])', 'click(2)', 'click([42, 48], { mouseButton: "right" })', 'click([42, 48], { clickCount: 2 })',
    'pressKey("Enter")', 'pressKey(2, "Meta+Enter")', 'paste("sample")', 'typeText([10,20],"sample")',
    'scroll(null,"down")', 'drag([40,42],[50,52])', 'setValue(2,"sample")',
  ])('refuses %s before the driver and keeps the page unchanged', async action => {
    const prior = logged()
    sent.length = 0
    expect((await js('await app.' + action)).error).toContain('read-only')
    expect(sent).toEqual([])
    expect(logged()).toEqual(prior)
  })
})
