/**
 * The acceptance list for working this computer's software from behind, against the real driver and real windows.
 * Run it on a Mac after changing computer-native.ts or moving the driver:
 *
 *   GUGU_TEST_CUA_DRIVER=<cua-driver> [GUGU_TEST_CHROME=<Chrome executable>] \
 *     pnpm exec vitest run tests/unit/desktop/lib/computerSession.real-driver.test.ts
 *
 * The driver inherits Accessibility and Screen Recording from the process that runs this. The test app stays behind,
 * but its menus show over whatever is on screen for a moment. Every case also asserts that the front app is unchanged.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createComputerSession } from '../../../../apps/desktop/electron/sessionpage/computer-commands'
import type { ComputerUse } from '../../../../apps/desktop/electron/sessionpage/computer-native'

vi.mock('electron', () => ({ webContents: {}, nativeImage: {}, BrowserWindow: {} }))
vi.mock('../../../../apps/desktop/electron/sessionpage/computer-tab-host', () => ({ bindComputerTabs: vi.fn() }))
vi.mock('@main/core/browser/leased-page-protocol', () => ({ leasePageProtocol: vi.fn() }))

const driver = process.env.GUGU_TEST_CUA_DRIVER
const chrome = process.env.GUGU_TEST_CHROME
const fixtures = path.resolve(__dirname, '../../../fixtures/computer-use')
const front = () => execFileSync('lsappinfo', ['front']).toString().trim()
const stop = (pattern: string) => {
  for (const pid of spawnSync('pgrep', ['-f', pattern]).stdout.toString().split('\n').filter(Boolean)) spawnSync('kill', [pid])
}

describe.skipIf(!driver || process.platform !== 'darwin')('working real software from behind', () => {
  let dir: string
  let log: string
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
  /** The number of a part of the window, or of the popup over it. */
  const num = (app: string, part: string) => `Number((await ${app}.getAXState({ disableDiffing: true })).match(/\\[(\\d+)\\][^\\n]*${part}/)[1])`
  /** Pixels of the window's picture per point, and the picture's height in points. */
  const picture = async (app: string, width: number) => {
    const [pixels, height] = JSON.parse((await ok(`const shot = await ${app}.getScreenshot(); console.log(JSON.stringify([shot.readUInt32BE(16), shot.readUInt32BE(20)]))`)).trim().split('\n').at(-1)!) as [number, number]
    return { scale: pixels / width, height: height / (pixels / width) }
  }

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
    const use: ComputerUse = async (name, args) => await client.callTool({ name, arguments: args }) as Awaited<ReturnType<ComputerUse>>
    computer = createComputerSession({ list: async () => [] } as never, use, new AbortController().signal)

    before = front()
    mkdirSync(path.join(dir, 'files'))
    writeFileSync(path.join(dir, 'files/a.txt'), 'a')
    execFileSync('open', ['-g', '-n', path.join(dir, 'Controls.app'), '--args', log, path.join(dir, 'files')])
    await effect('ready')
    await ok("var app = await cua.getApp({ windowId: (await cua.getState()).apps.find(one => one.app === 'Controls').windowId })")
  }, 120_000)

  afterAll(async () => {
    await client?.close()
    daemon?.kill()
    if (dir) {
      stop(dir)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  afterEach(() => expect(front()).toBe(before))

  it('picks an item of a menu the app draws itself', async () => {
    await ok(`await app.click(${num('app', '"Drawn menu"')})`)
    const { scale } = await picture('app', 200)
    await ok(`await app.click([${60 * scale}, ${49 * scale}])`)
    await effect('drawn-menu:New Secret Chat')
  })

  it('closes that menu with Escape', async () => {
    await ok(`await app.click(${num('app', '"Drawn menu"')}); await app.pressKey(null, 'Escape')`)
    await effect('escape:drawn-menu')
  })

  it('types on while a completion list is open, and closes it with Escape', async () => {
    await ok(`await app.typeText(${num('app', 'AXTextField')}, 'ab'); await app.typeText(null, 'cd')`)
    await effect('field:abcd')
    await ok("await app.pressKey(null, 'Escape')")
    await effect('escape:completions')
  })

  it('chooses in a pop-up button without opening it', async () => {
    await ok(`await app.setValue(${num('app', 'AXPopUpButton')}, 'Large')`)
    await effect('popup-button:Large')
  })

  it('drags', async () => {
    const { scale, height } = await picture('app', 480)
    const y = (height - 190) * scale
    await ok(`await app.drag([${40 * scale}, ${y}], [${170 * scale}, ${y}])`)
    await effect(/^drag:1[23]\d$/)
  })

  it('scrolls', async () => {
    const { scale, height } = await picture('app', 480)
    await ok(`await app.scroll([${340 * scale}, ${(height - 200) * scale}], 'down', 1)`)
    await effect(/^scroll:[1-9]/)
  })

  it('picks in a system menu the app opened', async () => {
    await ok(`await app.click(${num('app', '"System menu"')})`)
    await effect('system-menu-open')
    await ok(`await app.click(${num('app', 'AXMenuItem "Archive"')})`)
    await effect('system-menu:Archive')
  })

  it('closes a system menu with Escape', async () => {
    await ok(`await app.click(${num('app', '"System menu"')})`)
    await ok("await app.pressKey(null, 'Escape')")
    await vi.waitFor(() => expect(logged().filter(line => line === 'system-menu-closed')).toHaveLength(2), { timeout: 5000 })
  })

  it('either opens a pop-up button or says to set its value', async () => {
    const run = await js(`await app.click(${num('app', 'AXPopUpButton')})`)
    if (run.error) expect(run.error).toContain('setValue()')
    else await ok("await app.pressKey(null, 'Escape')")
  })

  it('either works a context menu or says that nothing was sent', async () => {
    const run = await js(`await app.click(${num('app', '"Right click me"')}, { mouseButton: 'right' })`)
    if (run.error) {
      expect(run.error).toContain('Nothing was sent')
      return
    }
    await ok(`await app.click(${num('app', 'AXMenuItem "Pin"')})`)
    await effect('system-menu:Pin')
  })

  it('opens a file from the system Open panel by number, and sends nothing to it by point', async () => {
    await ok(`await app.click(${num('app', '"Open file"')})`)
    const open = () => ok('await app.getAXState({ disableDiffing: true })')
    await vi.waitFor(async () => expect(await open()).toContain('a.txt'), { timeout: 8000 })
    const by = await js('await app.click([200, 130])')
    expect(by.error).toContain('nothing was sent')
    await ok(`await app.click(${num('app', 'AXTextField = "a.txt"')})`)
    await ok(`await app.click(${num('app', 'AXButton "Open"')})`)
    await effect('open:a.txt')
  })

  it('sends nothing by point to the system Save panel either', async () => {
    await ok(`await app.click(${num('app', '"Save file"')})`)
    await vi.waitFor(async () => expect(await ok('await app.getAXState({ disableDiffing: true })')).toContain('system file panel'), { timeout: 8000 })
    expect((await js('await app.click([200, 130])')).error).toContain('nothing was sent')
    await ok(`await app.click(${num('app', 'AXButton "Cancel"')})`)
    await effect('save:cancel')
  })

  it('answers a sheet of the app by point', async () => {
    await ok(`await app.click(${num('app', '"Delete note"')})`)
    await vi.waitFor(async () => expect(await ok('await app.getAXState({ disableDiffing: true })')).toContain('A sheet is open'), { timeout: 8000 })
    await effect(/^keep-at:/)
    const [x, y, width] = logged().find(line => line.startsWith('keep-at:'))!.slice(8).split(',').map(Number) as [number, number, number]
    const { scale } = await picture('app', width)
    await ok(`await app.click([${x * scale}, ${y * scale}])`)
    await effect('alert:Keep')
  })

  it('answers a sheet put on top of the Save panel', async () => {
    const read = () => ok('await app.getAXState({ disableDiffing: true })')
    await ok(`await app.click(${num('app', '"Save over"')})`)
    await vi.waitFor(async () => expect(await read()).toContain('system file panel'), { timeout: 8000 })
    await ok(`await app.click(${num('app', 'AXButton "Save"')})`)
    await vi.waitFor(async () => expect(await read()).toContain('Replace'), { timeout: 8000 })
    await ok(`await app.click(${num('app', 'AXButton "Cancel"')})`)
    await vi.waitFor(async () => expect(await read()).not.toContain('Replace'), { timeout: 8000 })
    await ok(`await app.click(${num('app', 'AXButton "Cancel"')})`)
    await effect('save-over:cancel')
  })

  it('keeps what is typed on its own window while another window of the app has a panel open', async () => {
    await ok(`await app.click(${num('app', '"Other document"')})`)
    await ok("var other = await cua.getApp({ windowId: (await cua.getState()).apps.find(one => one.title === 'Other document').windowId })")
    await vi.waitFor(async () => expect(await ok('await other.getAXState({ disableDiffing: true })')).toContain('system file panel'), { timeout: 8000 })
    expect(await ok('await app.getAXState({ disableDiffing: true })')).not.toContain('panel is open')
    await ok(`await app.click(${num('app', 'AXTextField')})`)
    await ok("await app.typeText(null, 'mine')")
    await effect(/^field:.*mine/)
    await ok("await app.pressKey(null, 'Return')")
    expect(logged().filter(line => line.startsWith('other:'))).toEqual([])
    // The completion list the typing opened is a window of the app too: close it before working the other window.
    await ok("await app.pressKey(null, 'Escape')")
    await ok(`await other.click(${num('other', 'AXButton "Cancel"')})`)
    await effect('other:cancel')
  })

  describe.skipIf(!chrome)('a page in the person’s Chrome', () => {
    let at: (name: 'rows' | 'area') => Promise<[number, number]>
    const titled = (title: RegExp) => vi.waitFor(async () => expect(await ok("console.log((await cua.getState()).apps.map(one => one.title).join('\\n'))")).toMatch(title), { timeout: 8000 })

    beforeAll(async () => {
      const page = path.join(dir, 'page.html')
      // The page says where its parts are in its window, in points: [width, rows x, rows y, area x, area y].
      writeFileSync(page, readFileSync(path.join(fixtures, 'page.html'), 'utf8').replace('</body>', `<script>
const where = part => { const box = part.getBoundingClientRect(); return [box.x + 40, box.y + outerHeight - innerHeight + box.height / 2] }
onload = () => document.title = 'controls-page ' + JSON.stringify([outerWidth, ...where(rows), ...where(area)])
</script></body>`))
      await client.callTool({ name: 'launch_app', arguments: { name: chrome!.replace(/\/Contents\/MacOS\/[^/]+$/, ''), creates_new_application_instance: true,
        additional_arguments: [`--user-data-dir=${path.join(dir, 'chrome')}`, '--no-first-run', '--no-default-browser-check', '--window-size=800,600', pathToFileURL(page).href] } })
      await titled(/controls-page \[/)
      const state = await ok("console.log(JSON.stringify((await cua.getState()).apps.find(one => one.title.startsWith('controls-page ['))))")
      const found = JSON.parse(state.trim().split('\n').at(-1)!) as { title: string; windowId: number }
      const [width, ...points] = JSON.parse(found.title.slice(found.title.indexOf('['), found.title.lastIndexOf(']') + 1)) as number[]
      await ok(`var page = await cua.getApp({ windowId: ${found.windowId} })`)
      at = async name => {
        const { scale } = await picture('page', width!)
        const from = name === 'rows' ? 0 : 2
        return [points[from]! * scale, points[from + 1]! * scale]
      }
      before = front()
    }, 60_000)

    it('chooses in a drop-down without opening it', async () => {
      await ok(`await page.setValue(${num('page', 'AXPopUpButton = "Alpha"')}, 'Bravo')`)
      await titled(/^select:Bravo/m)
    })

    // Chrome drops wheel events from behind, and the driver's way round it does not always find the list.
    it('either scrolls a list inside the page or says that it cannot from behind', async () => {
      const [x, y] = await at('rows')
      const run = await js(`await page.scroll([${x}, ${y}], 'down', 1)`)
      if (run.error) expect(run.error).toContain('Background scroll is unavailable')
      else await titled(/^scroll:[1-9]/m)
    })

    it('drags on the page', async () => {
      const [x, y] = await at('area')
      await ok(`await page.drag([${x}, ${y}], [${x * 4}, ${y}])`)
      await titled(/^drag:[1-9]/m)
    })
  })
})
