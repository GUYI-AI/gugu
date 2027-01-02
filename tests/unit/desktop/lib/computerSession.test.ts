import { existsSync, openSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ webContents: {}, nativeImage: {}, BrowserWindow: {} }))
vi.mock('../../../../apps/desktop/electron/sessionpage/computer-tab-host', () => ({ bindComputerTabs: vi.fn() }))
vi.mock('@main/core/browser/leased-page-protocol', () => ({ leasePageProtocol: vi.fn() }))
import type { ComputerUse } from '../../../../apps/desktop/electron/sessionpage/computer-native'
import { createComputerSession } from '../../../../apps/desktop/electron/sessionpage/computer-commands'

const link = 'gugu-session://mine/tab/a'
const grants: AbortController[] = []
afterEach(() => { for (const grant of grants.splice(0)) grant.abort() })

/** The real script process; only the pages and the App behind the host are stand-ins. */
function session(act = vi.fn(async (action: { kind: string }, _signal: AbortSignal): Promise<unknown> => `did ${action.kind}`),
  use = vi.fn<ComputerUse>(async () => ({ isError: true, content: [{ type: 'text', text: 'No Computer Use here' }] }))) {
  const grant = new AbortController()
  grants.push(grant)
  const leases: AbortController[] = []
  const borrow = vi.fn(async () => {
    const lease = new AbortController()
    leases.push(lease)
    return { signal: lease.signal, kind: 'browser', title: 'A page', act, closeTab: vi.fn(async () => {}), release: vi.fn(async () => lease.abort()) }
  })
  const tabs = { borrow, open: vi.fn(async () => link), list: vi.fn(async () => [{ link, title: 'A page', kind: 'web', where: 'yours', canBorrow: true }]) }
  const computer = createComputerSession(tabs as never, use, grant.signal)
  const js = (code: string, timeout = 10_000, signal = new AbortController().signal) => computer.run(code, timeout, signal)
  return { js, computer, act, borrow, leases, grant }
}
const said = (run: { output: object[] }) => run.output.map(part => 'text' in part ? part.text : 'image').join('\n')

describe('the js tool’s session', () => {
  it('explains itself once, keeps variables between calls, and says where a script went wrong', async () => {
    const { js } = session()
    expect(said(await js('(await cua.getState()).tabs.length'))).toMatch(/^# How to use cua[\s\S]*\n1$/)
    expect(said(await js('const tab = await cua.getTab((await cua.getState()).tabs[0].link); await tab.getAXState()'))).toBe('did ax')
    expect(said(await js('void await tab.click(3)\nconst again = 1'))).toBe('')
    expect(said(await js('const again = 2; again'))).toBe('2')
    expect((await js('again\nnope()')).error).toMatch(/nope is not defined[\s\S]*:2:/)
    expect(said(await js('console.log("kept", { again }); nodeRepl.emitImage(Buffer.from("x"))'))).toBe('kept { again: 2 }\nimage')
  })

  it('refuses whatever is not one of its commands, however the script sends it', async () => {
    const { js, act } = session()
    // The line itself, as a script that looks for it finds it.
    await js("var run; void process.prependListener('message', m => { if (m.type === 'run') run = m.id })")
    const attempt = async (command: string) => said(await js(`await new Promise(done => {
      process.on('message', m => { if (m.id === 999) done(m.error ?? 'DONE') })
      process.send({ type: 'command', run, id: 999, command: ${command} })
    })`))
    expect(await attempt("{ kind: 'state' }")).toContain('DONE')
    for (const command of ["{ kind: 'message_send', text: 'hi' }", "{ kind: 'state', agent: 'user:other' }", "{ kind: 'act', handle: crypto.randomUUID(), action: { kind: 'debugger', method: 'Runtime.evaluate' } }"]) {
      expect(await attempt(command)).toMatch(/Invalid|[Uu]nrecognized/)
    }
    expect(act).not.toHaveBeenCalled()
  })

  it.runIf(process.platform === 'linux')('starts with none of the host’s environment or open files', async () => {
    const marker = join(tmpdir(), `gugu-computer-${process.pid}`)
    writeFileSync(marker, '')
    const fd = openSync(marker, 'r')
    process.env.GUGU_HOST_ONLY = 'yes'
    try {
      const { js } = session()
      const { output } = await js('JSON.stringify({ pid: process.pid, env: Object.keys(process.env) })')
      const { pid, env } = JSON.parse((output[0] as { text: string }).text) as { pid: number; env: string[] }
      expect(pid).not.toBe(process.pid)
      expect(env).toEqual(['ELECTRON_RUN_AS_NODE'])
      const open = readdirSync(`/proc/${pid}/fd`).flatMap(name => { try { return [readlinkSync(`/proc/${pid}/fd/${name}`)] } catch { return [] } })
      expect(open).not.toContain(marker)
    } finally { delete process.env.GUGU_HOST_ONLY; rmSync(marker); void fd }
  })

  it('cancels the action under way at the time limit, and keeps the variables when the script takes it', async () => {
    let cancelled = false
    const { js, leases } = session(vi.fn((_action, signal: AbortSignal) => new Promise((_, reject) =>
      signal.addEventListener('abort', () => { cancelled = true; reject(new Error('stopped')) }))))
    await js('var tab = await cua.getTab("x"); var kept = 5')
    expect((await js('await tab.click(1)', 1_000)).error).toMatch(/ran past 1000 ms.*stopped/)
    expect(cancelled).toBe(true)
    expect(leases[0]!.signal.aborted).toBe(true)
    expect(said(await js('kept'))).toBe('5')
  })

  it('ends a script that will not stop, says its variables are gone, and starts afresh', async () => {
    const { js } = session()
    await js('var kept = 5')
    await expect(js('for (;;) {}', 1_000)).rejects.toThrow(/ran past 1000 ms.*variables are gone/)
    expect(said(await js('typeof kept'))).toBe('undefined')
  })

  it('borrows a page again after it was given back, and ends with the session', async () => {
    const { js, borrow, leases, grant } = session()
    const pid = Number(said(await js('var tab = await cua.getTab("x"); process.pid')))
    leases[0]!.abort()
    expect(said(await js('await tab.getAXState()'))).toBe('did ax')
    expect(borrow).toHaveBeenCalledTimes(2)
    grant.abort()
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow())
    expect(existsSync(`/proc/${pid}/fd`)).toBe(false)
  })

  it('gives a chat’s tab back soon after the last action, and keeps its own for people to watch', async () => {
    const { js, leases } = session()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      expect((await js('await cua.getTab("gugu-chat://group/tab/ui"); await cua.getTab("gugu-session://mine/tab/a")')).error).toBeUndefined()
      const held = () => leases.map(({ signal }) => !signal.aborted)
      expect(held()).toEqual([true, true])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(held()).toEqual([false, true])
      await vi.advanceTimersByTimeAsync(4 * 60_000)
      expect(held()).toEqual([false, false])
    } finally { vi.useRealTimers() }
  })

  it('says that web pages still work when this computer’s software cannot be listed', async () => {
    const { js } = session()
    expect(said(await js('(await cua.getState()).apps'))).toMatch(/No Computer Use here \(Only this computer's own software needs that\. Web tabs/)
  })

  it('takes a launched app’s process from beside its windows, where Windows names it', async () => {
    const use = vi.fn<ComputerUse>(async tool => ({ content: [{ type: 'text', text: tool }], structuredContent: tool === 'launch_app'
      ? { pid: 44, windows: [{ window_id: 3, title: 'Untitled - Notepad', layer: 0, is_on_screen: true }] } : { snapshot_id: 's7' } }))
    const { js } = session(undefined, use)
    expect((await js('var notepad = await cua.getApp("Notepad"); await notepad.getAXState()')).error).toBeUndefined()
    expect(use.mock.calls.find(([tool]) => tool === 'get_window_state')?.[1]).toMatchObject({ pid: 44, window_id: 3 })
  })

  it('sends a single click train and a single key chord to the selected window', async () => {
    const use = vi.fn<ComputerUse>(async tool => ({ content: [], structuredContent: tool === 'get_window_state'
      ? { snapshot_id: 's00000007' } : { windows: [{ window_id: 3, pid: 44, title: 'Draft', layer: 0, is_on_screen: true }] } }))
    const { js } = session(undefined, use)
    const result = await js(`var app = await cua.getApp({ windowId: 3 })
      await app.getAXState()
      await app.click(4, { clickCount: 2 })
      await app.click([24, 70], { mouseButton: 'right' })
      await app.click([40, 97], { mouseButton: 'middle', key: 'Control+Shift' })
      await app.pressKey(null, 'Control+Shift+P')
      await app.pressKey(null, 'Escape')`)
    expect(result.error).toBeUndefined()
    expect(use.mock.calls.filter(([name]) => name !== 'get_window_state' && name !== 'list_windows')
      .map(([name, args]) => [name, args])).toEqual([
      ['click', { element_token: 's00000007:4', count: 2 }],
      ['click', { pid: 44, window_id: 3, x: 24, y: 70, button: 'right' }],
      ['click', { pid: 44, window_id: 3, x: 40, y: 97, button: 'middle', modifier: ['ctrl', 'shift'] }],
      ['press_key', { pid: 44, window_id: 3, key: 'p', modifiers: ['ctrl', 'shift'] }],
      ['press_key', { pid: 44, window_id: 3, key: 'escape' }],
    ])
  })

  it('works this computer’s software with the same words, numbered by its last read', async () => {
    const use = vi.fn<ComputerUse>(async tool => ({ content: [{ type: 'text', text: tool }], structuredContent: tool === 'get_window_state' ? { snapshot_id: 's7' }
      : { windows: [{ window_id: 3, pid: 44, app_name: 'Notes', title: 'Shopping', layer: 0, is_on_screen: true }, { window_id: 9, pid: 44, title: 'A menu', layer: 101 }] } }))
    const { js } = session(undefined, use)
    expect(said(await js('(await cua.getState()).apps'))).toContain("[ { app: 'Notes', title: 'Shopping', windowId: 3 } ]")
    expect((await js('var notes = await cua.getApp("Notes"); await notes.click(5)')).error).toMatch(/Read getAXState/)
    await js('await notes.getAXState(); await notes.click(5); await notes.pressKey(null, "Meta+Enter"); await notes.typeText(6, "tea"); await notes.getAXState()')
    expect(use.mock.calls.slice(1).filter(([tool]) => tool !== 'list_windows').map(([tool, args]) => [tool, args])).toEqual([
      ['launch_app', { name: 'Notes' }], ['get_window_state', { pid: 44, window_id: 3, include_screenshot: false }],
      ['click', { element_token: 's7:5' }], ['press_key', { pid: 44, window_id: 3, key: 'return', modifiers: [process.platform === 'darwin' ? 'cmd' : process.platform === 'win32' ? 'win' : 'super'] }], ['type_text', { element_token: 's7:6', text: 'tea' }],
      ['get_window_state', { pid: 44, window_id: 3, include_screenshot: false, since: 'latest' }],
    ])
    expect((await js('await notes.goto("https://example.com")')).error).toMatch(/Only a web page/)
  })

  it('tells the agent what the App says with a picture, once a call, and leaves out the driver’s own lines', async () => {
    let words = 'window_id=7 pid=5 size=8x8\nScreenshot only: snapshot s1 keeps its rows, and its element_tokens (s1:N) stay valid.'
    const use = vi.fn<ComputerUse>(async (tool) => tool === 'list_windows'
      ? { content: [], structuredContent: { windows: [{ window_id: 7, pid: 5, title: 'Notes', is_on_screen: true }] } }
      : { content: [{ type: 'text', text: words }, { type: 'image', data: 'cG5n', mimeType: 'image/png' }] })
    const { js } = session(undefined, use)
    await js('const app = await cua.getApp({ windowId: 7 })')
    expect(said(await js('String(await app.getScreenshot())'))).toBe('png')
    words += '\nSomething about this picture.'
    expect(said(await js('await app.getScreenshot(); String(await app.getScreenshot())'))).toBe('Something about this picture.\npng')
    expect(said(await js('String((await app.getAXStateAndScreenshot()).screenshot)'))).toBe('Something about this picture.\npng')
  })

  it('says that a window names no parts, rather than that nothing changed', async () => {
    const { js } = session(undefined, vi.fn<ComputerUse>(async tool => ({ content: [], structuredContent: tool === 'get_window_state' ? { snapshot_id: 's1' }
      : { windows: [{ window_id: 3, pid: 44, title: 'A prompt' }] } })))
    expect(said(await js('var prompt = await cua.getApp({ windowId: 3 }); await prompt.getAXState()'))).toMatch(/names none of its parts/)
    expect(said(await js('await prompt.getAXState()'))).toContain('No changes.')
    expect(said(await js('await prompt.getAXState({ disableDiffing: true })'))).toMatch(/names none of its parts/)
  })

  it('says a refusal of the driver in words this agent has', async () => {
    const told = async (text: string) => (await session(undefined, vi.fn<ComputerUse>(async () => ({ isError: true, content: [{ type: 'text', text }] }))).js('await cua.getApp("notepad")')).error
    expect(await told('Background minimized launch is unavailable. Launch without start_minimized only when asked.')).toMatch(/Ask the person to open it, wait for them/)
    expect(await told('No screenshot frame for window 6: call get_window_state(pid:2, window_id:6) and take x,y from that image.')).toMatch(/call getScreenshot\(\) and take/)
    expect(await told('element_outside_target_window; take a fresh get_window_state snapshot')).toMatch(/fresh getAXState\(\) snapshot/)
    // The agent gets every line of a refusal, not only the first.
    const both = await told('Background click was refused.\nIf it did not land, re-call with delivery_mode:"foreground".')
    expect(both).toMatch(/^Error: Background click was refused\.\nIf it did not land, look again with getScreenshot\(\)\. Never bring the window forward/)
    expect(both).not.toMatch(/delivery_mode/)
  })

  it('types at a point or at the cursor however the place is given', async () => {
    const use = vi.fn<ComputerUse>(async tool => ({ content: [{ type: 'text', text: tool }], structuredContent: { windows: [{ window_id: 3, pid: 44, app_name: 'WeChat', title: 'WeChat', layer: 0, is_on_screen: true }] } }))
    const { js } = session(undefined, use)
    await js('var chat = await cua.getApp("WeChat"); await chat.typeText("hi"); await chat.typeText([10, 20], "there"); await chat.pressKey([10, 20], "Enter"); await chat.paste(undefined, "end"); await chat.pressKey("Escape")')
    const target = { pid: 44, window_id: 3 }
    // A point goes with the input in one call: the driver types only where its click took the focus.
    expect(use.mock.calls.slice(1).filter(([tool]) => tool !== 'list_windows').map(([tool, args]) => [tool, args])).toEqual([
      ['type_text', { ...target, text: 'hi' }],
      ['type_text', { ...target, x: 10, y: 20, text: 'there' }],
      ['press_key', { ...target, x: 10, y: 20, key: 'return' }],
      ['type_text', { ...target, text: 'end' }],
      ['press_key', { ...target, key: 'escape' }],
    ])
    // Whatever is wrong is said before anything reaches the window.
    use.mockClear()
    for (const call of ['chat.typeText([10, 20])', 'chat.pressKey([10, 20], "")', 'chat.typeText([10, 20], 5)']) {
      expect((await js(`await ${call}`)).error).toMatch(/Invalid|expected/)
    }
    expect(use).not.toHaveBeenCalled()
  })

  it('never passes on the driver’s offer to bring the window forward', async () => {
    const use = vi.fn<ComputerUse>(async tool => tool === 'type_text'
      ? { content: [{ type: 'text', text: 'Sent (unverified) 3 char(s) via CGEvent. Verify via screenshot, and re-call with delivery_mode:"foreground" if it didn\'t.' }] }
      : { content: [], structuredContent: { windows: [{ window_id: 3, pid: 44, title: 'A page', is_on_screen: true }] } })
    const { js } = session(undefined, use)
    const text = said(await js('var page = await cua.getApp("Google Chrome"); await page.typeText(null, "abc")'))
    expect(text).toContain('Sent (unverified) 3 char(s) via CGEvent.')
    expect(text).not.toMatch(/delivery_mode|re-call/)
    expect(text).toMatch(/Never bring the window forward or work it with osascript, System Events/)
  })

  it('works an app’s own popup while it is open, and the window again after', async () => {
    const bounds = { x: 200, y: 400, width: 480, height: 352 }
    const main = { window_id: 3, pid: 44, app_name: 'Telegram', title: 'Telegram', layer: 0, z_index: 0, is_on_screen: true, bounds }
    const menu = { window_id: 9, pid: 44, title: '', layer: 1000, z_index: 1, is_on_screen: true, bounds: { x: 216, y: 480, width: 202, height: 132 } }
    let popups: object[] = [menu, { ...menu, window_id: 11, layer: 1000, z_index: 2, bounds: { ...menu.bounds, height: 18 } }, { ...menu, window_id: 12, layer: 3, z_index: 3 }]
    const use = vi.fn<ComputerUse>(async (tool, args) => ({ content: tool === 'get_window_state' ? [{ type: 'text', text: `part of ${args.window_id}` }, { type: 'image', data: 'cG5n', mimeType: 'image/png' }] : [{ type: 'text', text: tool }],
      structuredContent: tool === 'get_window_state' ? { snapshot_id: `s${args.window_id}` } : { windows: 'pid' in args ? [main, ...popups] : [main] } }))
    const { js } = session(undefined, use)
    const sent = () => use.mock.calls.filter(([tool]) => tool !== 'list_windows' && tool !== 'launch_app').map(([tool, args]) => [tool, args.window_id ?? args.element_token, args.x])
    await js('var app = await cua.getApp("Telegram")')
    // The tooltip and the floating panel are not what the app is asking about; the menu is.
    expect(said(await js('await app.getAXState()'))).toBe('A popup of this app is open over the window. This is the popup:\npart of 9')
    await js('await app.getScreenshot(); await app.click([60, 49]); await app.click(2)')
    expect(sent()).toEqual([['get_window_state', 9, undefined], ['get_window_state', 9, undefined], ['click', 9, 60], ['click', 's9:2', undefined]])
    popups = []
    use.mockClear()
    // A point read off the popup is not a point of the window.
    expect((await js('await app.click([60, 49])')).error).toMatch(/popup has closed or changed; nothing was sent/)
    expect(said(await js('await app.getAXState()'))).toBe('part of 3')
    await js('await app.click([60, 49])')
    expect(sent()).toEqual([['get_window_state', 3, undefined], ['click', 3, 60]])
    expect(use.mock.calls.find(([tool]) => tool === 'get_window_state')![1]).not.toHaveProperty('since')
  })

  it('reads a system menu’s items from the window that holds them', async () => {
    const bounds = { x: 200, y: 400, width: 480, height: 352 }
    const main = { window_id: 3, pid: 44, app_name: 'Notes', title: 'Notes', layer: 0, is_on_screen: true, bounds }
    const menu = { window_id: 9, pid: 44, title: '', layer: 101, is_on_screen: true, bounds: { x: 460, y: 720, width: 88, height: 82 } }
    const use = vi.fn<ComputerUse>(async (tool, args) => ({ content: [{ type: 'text', text: tool === 'get_window_state' && args.window_id === 3 ? '- [7] AXMenuItem "Pin"' : '' }],
      structuredContent: tool !== 'get_window_state' ? { windows: 'pid' in args ? [main, menu] : [main] } : args.window_id === 9 ? { ax_host_window_id: 3 } : { snapshot_id: 's4' } }))
    const { js } = session(undefined, use)
    const text = said(await js('var app = await cua.getApp("Notes"); await app.getAXState()'))
    expect(text).toMatch(/system menu[\s\S]*\[7\] AXMenuItem "Pin"/)
    await js('await app.click(7)')
    expect(use.mock.calls.at(-1)!.slice(0, 2)).toEqual(['click', { element_token: 's4:7' }])
  })

  it('keeps keys and text on the window while a menu or list is open, and gives them to a modal panel', async () => {
    const bounds = { x: 200, y: 400, width: 480, height: 352 }
    const main = { window_id: 3, pid: 44, app_name: 'Notes', title: 'Notes', layer: 0, z_index: 0, is_on_screen: true, bounds }
    const over = { window_id: 9, pid: 44, title: '', z_index: 1, is_on_screen: true, bounds: { x: 216, y: 480, width: 202, height: 132 } }
    let layer = 101
    const use = vi.fn<ComputerUse>(async (tool, args) => ({ content: [{ type: 'text', text: tool }], structuredContent: { windows: 'pid' in args ? [main, { ...over, layer }] : [main] } }))
    const { js } = session(undefined, use)
    const sent = () => use.mock.calls.filter(([tool]) => tool !== 'list_windows' && tool !== 'launch_app').map(([tool, args]) => [tool, args.window_id])
    const keys = 'await app.pressKey(null, "Escape"); await app.typeText(null, "te"); await app.pressKey(null, "Meta+A")'
    await js(`var app = await cua.getApp("Notes"); ${keys}`)
    expect(sent()).toEqual([['press_key', 3], ['type_text', 3], ['press_key', 3]])
    layer = 8
    use.mockClear()
    await js(keys)
    expect(sent()).toEqual([['press_key', 9], ['type_text', 9], ['press_key', 9]])
  })

  it('works a sheet in front of the window, sends a file panel nothing by point, and leaves another window alone', async () => {
    const bounds = { x: 200, y: 400, width: 480, height: 452 }
    const main = { window_id: 3, pid: 44, app_name: 'Notes', title: 'Notes', layer: 0, z_index: 0, is_on_screen: true, bounds }
    const panel = { ...main, window_id: 9, title: 'Open', z_index: 1, bounds: { x: 0, y: 460, width: 880, height: 448 } }
    let other = '- [0] AXWindow "Another note"'
    // The window's own parts hold its sheet, at the sheet's place on the screen.
    const held = [{ role: 'AXSheet', frame: { x: panel.bounds.x, y: panel.bounds.y, w: panel.bounds.width, h: panel.bounds.height } }]
    const use = vi.fn<ComputerUse>(async (tool, args) => ({ content: [{ type: 'text', text: tool === 'get_window_state' && args.window_id === 9 ? other : tool }],
      structuredContent: tool === 'get_window_state' ? { snapshot_id: `s${args.window_id}`, ...(args.tree_format ? { elements: held } : {}) } : { windows: 'pid' in args ? [main, panel] : [main] } }))
    const sent = () => use.mock.calls.filter(([tool]) => tool === 'click' || tool === 'press_key').map(([tool, args]) => [tool, args.window_id ?? args.element_token])
    const first = session(undefined, use)
    await first.js('var app = await cua.getApp("Notes"); await app.getAXState(); await app.click([5, 5])')
    expect(sent()).toEqual([['click', 3]])

    other = '- [0] AXSheet (open) [id=open-panel actions=[raise]]'
    use.mockClear()
    const { js } = session(undefined, use)
    expect(said(await js('var app = await cua.getApp("Notes"); await app.getAXState()'))).toMatch(/system file panel[\s\S]*AXSheet/)
    expect((await js('await app.click([60, 49])')).error).toContain('does not reach a system file panel; nothing was sent')
    await js('await app.click(4); await app.pressKey(null, "Escape")')
    expect(sent()).toEqual([['click', 's9:4'], ['press_key', 9]])
    // It is asked what it is once: a second ask would replace the numbers just read.
    expect(use.mock.calls.filter(([tool, args]) => tool === 'get_window_state' && args.max_elements === 1)).toHaveLength(1)
  })

  it('leaves a sheet of another window of the same app alone', async () => {
    const bounds = { x: 200, y: 400, width: 480, height: 452 }
    const main = { window_id: 3, pid: 44, app_name: 'Notes', title: 'A', layer: 0, z_index: 0, is_on_screen: true, bounds }
    const second = { ...main, window_id: 4, title: 'B', z_index: 1, bounds: { ...bounds, x: 330 } }
    const panel = { ...main, window_id: 9, title: 'Save', z_index: 2, bounds: { x: 385, y: 521, width: 370, height: 210 } }
    const use = vi.fn<ComputerUse>(async (tool, args) => ({ content: [{ type: 'text', text: tool === 'get_window_state' && args.window_id === 9 ? '- [0] AXSheet (save) [id=save-panel]' : `- [0] AXWindow "${args.window_id}"` }],
      structuredContent: tool === 'get_window_state' ? { snapshot_id: `s${args.window_id}`, ...(args.tree_format ? { elements: [] } : {}) } : { windows: 'pid' in args ? [main, second, panel] : [main] } }))
    const { js } = session(undefined, use)
    expect(said(await js('var app = await cua.getApp("Notes"); await app.getAXState()'))).toContain('AXWindow "3"')
    await js('await app.click(4); await app.typeText(null, "hello"); await app.pressKey(null, "Return")')
    expect(use.mock.calls.filter(([tool]) => ['click', 'type_text', 'press_key'].includes(tool)).map(([tool, args]) => [tool, args.window_id ?? args.element_token]))
      .toEqual([['click', 's3:4'], ['type_text', 3], ['press_key', 3]])
    // Asked once: each ask replaces the numbers the agent holds for the window.
    expect(use.mock.calls.filter(([, args]) => args.tree_format)).toHaveLength(1)
  })

  it('does not report a press that opened a menu as failed', async () => {
    const bounds = { x: 200, y: 400, width: 480, height: 352 }
    const main = { window_id: 3, pid: 44, app_name: 'Notes', title: 'Notes', layer: 0, is_on_screen: true, bounds }
    const menu = { window_id: 9, pid: 44, title: '', layer: 101, is_on_screen: true, bounds: { x: 460, y: 500, width: 88, height: 58 } }
    let opened = false
    const use = vi.fn<ComputerUse>(async (tool, args) => tool === 'click'
      ? { isError: true, content: [{ type: 'text', text: 'AX action failed: AXUIElementPerformAction(AXPress) returned -25204' }] }
      : { content: [], structuredContent: tool === 'get_window_state' ? { snapshot_id: 's1' } : { windows: 'pid' in args && opened ? [main, menu] : [main] } })
    const { js } = session(undefined, use)
    await js('var app = await cua.getApp("Notes"); await app.getAXState()')
    expect((await js('await app.click(1)')).error).toContain('-25204')
    opened = true
    expect((await js('await app.click(1)')).error).toBeFalsy()
  })

  it('reports a press that failed inside a popup which then closed', async () => {
    const bounds = { x: 200, y: 400, width: 480, height: 352 }
    const main = { window_id: 3, pid: 44, app_name: 'Notes', title: 'Notes', layer: 0, is_on_screen: true, bounds }
    const menu = { window_id: 9, pid: 44, title: '', layer: 101, is_on_screen: true, bounds: { x: 460, y: 500, width: 88, height: 58 } }
    let opened = true
    const use = vi.fn<ComputerUse>(async (tool, args) => {
      if (tool === 'click') {
        opened = false
        return { isError: true, content: [{ type: 'text', text: 'AX action failed: AXUIElementPerformAction(AXPress) returned -25204' }] }
      }
      return { content: [], structuredContent: tool === 'get_window_state' ? { snapshot_id: 's1' } : { windows: 'pid' in args && opened ? [main, menu] : [main] } }
    })
    const { js } = session(undefined, use)
    await js('var app = await cua.getApp("Notes"); await app.getAXState()')
    expect((await js('await app.click(1)')).error).toContain('-25204')
  })

  it('takes neither of two sheets at one place, and the front one of a sheet on a sheet', async () => {
    const bounds = { x: 200, y: 400, width: 480, height: 452 }
    const main = { window_id: 3, pid: 44, app_name: 'Notes', title: 'A', layer: 0, z_index: 0, is_on_screen: true, bounds }
    const panel = { ...main, window_id: 9, title: 'Save', z_index: 1, bounds: { x: 255, y: 521, width: 370, height: 210 } }
    const frame = ({ bounds: at }: typeof panel) => ({ role: 'AXSheet', frame: { x: at.x, y: at.y, w: at.width, h: at.height } })
    const run = async (over: (typeof panel)[], held: (typeof panel)[]) => {
      const use = vi.fn<ComputerUse>(async (tool, args) => ({ content: [{ type: 'text', text: tool === 'get_window_state' && args.window_id !== 3 ? `- [0] AXSheet of ${args.window_id}` : `- [0] AXWindow "${args.window_id}"` }],
        structuredContent: tool === 'get_window_state' ? { snapshot_id: `s${args.window_id}`, ...(args.tree_format ? { elements: held.map(frame) } : {}) } : { windows: 'pid' in args ? [main, ...over] : [main] } }))
      const { js } = session(undefined, use)
      const outline = said(await js('var app = await cua.getApp("Notes"); await app.getAXState()'))
      await js('await app.pressKey(null, "Return")')
      return [outline, use.mock.calls.find(([tool]) => tool === 'press_key')![1].window_id] as const
    }
    // Another window exactly behind this one has a panel of the same size.
    const theirs = { ...panel, window_id: 10, z_index: 2 }
    const [twins, sentTo] = await run([panel, theirs], [panel])
    expect(twins).toContain('AXWindow "3"')
    expect(sentTo).toBe(3)
    // "Replace?" over the Save panel: both are the window's own, and the front one is the one to answer.
    const alert = { ...panel, window_id: 11, title: '', z_index: 2, bounds: { x: 310, y: 560, width: 260, height: 180 } }
    const [nested, answered] = await run([panel, alert], [panel, alert])
    expect(nested).toContain('AXSheet of 11')
    expect(answered).toBe(11)
  })

  it('takes a point under an app’s own dropdown to the dropdown', async () => {
    const use = vi.fn<ComputerUse>(async (tool, args) => tool === 'click' && args.window_id === 3
      ? { isError: true, content: [{ type: 'text', text: 'Background pointer press refused' }], structuredContent: { code: 'target_occluded', covering_window: 9, covering_bounds: { x: 199, y: 125, width: 738, height: 218 }, screen_point: [384, 205] } }
      : { content: [{ type: 'text', text: `${tool} ${args.window_id}` }], structuredContent: tool === 'get_window_state' ? { screenshot_width: 1476 } : { windows: [{ window_id: 3, pid: 44, title: 'A page', is_on_screen: true }] } })
    const { js } = session(undefined, use)
    expect(said(await js('var page = await cua.getApp("Google Chrome"); await page.click([284, 105])'))).toMatch(/popup of this app was open over that point[\s\S]*click 9/)
    expect(use.mock.calls.filter(([tool]) => tool === 'get_window_state' || tool === 'click').map(([tool, args]) => [tool, args.window_id, args.x, args.y])).toEqual([
      ['click', 3, 284, 105], ['get_window_state', 9, undefined, undefined], ['click', 9, 370, 160],
    ])
  })

  it('tells the person how to let a closed, hidden or far window be worked from behind', async () => {
    const told = async (now: object[]) => {
      const use = vi.fn<ComputerUse>(async (tool, args) => tool === 'click'
        ? { isError: true, content: [{ type: 'text', text: 'Background input refused (off_space_or_ax_unresolved): window 3 is not among the process\'s current AXWindows' }] }
        : { content: [], structuredContent: { windows: 'pid' in args ? now : [{ window_id: 3, pid: 44, app_name: '微信', title: '微信', is_on_screen: true }] } })
      return (await session(undefined, use).js('var chat = await cua.getApp("微信"); await chat.click([5, 5])')).error
    }
    expect(await told([])).toMatch(/「微信的窗口关掉了：请先打开它的窗口/)
    expect(await told([{ window_id: 3, pid: 44, is_on_screen: false, on_current_space: false }])).toMatch(/「微信的窗口在另一个桌面或全屏里/)
    expect(await told([{ window_id: 3, pid: 44, is_on_screen: false, on_current_space: true }])).toMatch(/「微信的窗口被最小化或隐藏了/)
    expect(await told([{ window_id: 3, pid: 44, is_on_screen: true, on_current_space: true }])).toMatch(/Read it again with getAXState\(\)/)
    // What the listing does not say is not guessed: read again.
    expect(await told([{ window_id: 3, pid: 44 }])).toMatch(/Read it again with getAXState\(\)/)
    expect(await told([{ window_id: 3, pid: 44, is_on_screen: false }])).toMatch(/Read it again with getAXState\(\)/)
    const silent = vi.fn<ComputerUse>(async (tool, args) => tool === 'click'
      ? { isError: true, content: [{ type: 'text', text: 'Background input refused (off_space_or_ax_unresolved)' }] }
      : { content: [], ...('pid' in args ? {} : { structuredContent: { windows: [{ window_id: 3, pid: 44, app_name: '微信', is_on_screen: true }] } }) })
    expect((await session(undefined, silent).js('var chat = await cua.getApp("微信"); await chat.click([5, 5])')).error).toMatch(/Read it again with getAXState\(\)/)
  })

  it('says why there is no software to work, and still lists the tabs', async () => {
    const state = said(await session().js('await cua.getState()'))
    expect(state).toContain('No Computer Use here')
    expect(state).toContain('A page')
  })
})
