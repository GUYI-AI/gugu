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
    expect((await js('await tab.pressKey("Enter")')).error).toContain('Control of that tab ended')
    expect(leases).toHaveLength(1)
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

  it('does not submit, retarget or close through a tab handle after control was lost', async () => {
    const { js, borrow, leases, act } = session()
    await js('var old = await cua.getTab("x"); await old.typeText("before")')
    leases[0]!.abort()
    act.mockClear()
    for (const action of ['pressKey("Enter")', 'click([20,20])', 'close()']) {
      expect((await js('await old.' + action)).error).toContain('Control of that tab ended')
    }
    expect(act).not.toHaveBeenCalled()
    expect(borrow).toHaveBeenCalledTimes(1)
    expect(said(await js('await old.getAXState()'))).toBe('did ax')
    expect((await js('await old.pressKey("Enter")')).error).toContain('Control of that tab ended')
    await js('var fresh = await cua.getTab("x"); await fresh.getAXState()')
    expect((await js('await old.pressKey("Enter")')).error).toContain('given back')
    expect(said(await js('await fresh.pressKey("Enter")'))).toBe('did key')
    expect(act.mock.calls.map(([action]) => action.kind)).toEqual(['ax', 'ax', 'key'])
    expect(borrow).toHaveBeenCalledTimes(2)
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

  it('lists existing windows on first access, even before the driver has been prepared', async () => {
    let downloaded = false
    const use = vi.fn<ComputerUse>(async tool => {
      if (tool === 'list_apps') downloaded = true
      if (!downloaded) throw new Error('The Computer Use driver is not downloaded. Opening a program by name downloads it first.')
      return { content: [], structuredContent: { windows: [{ window_id: 3, pid: 44, app_name: 'Notes', title: 'Shopping' }] } }
    })
    const { js } = session(undefined, use)
    const guide = said(await js('(await cua.getState()).apps'))
    expect(guide).toContain('read-only')
    expect(guide).not.toContain('Opening a program')
    expect(downloaded).toBe(false)
    expect(said(await js('var notes = await cua.getApp("Notes"); notes.title'))).toBe('Shopping')
    expect(use.mock.calls.map(([tool]) => tool)).toEqual(['list_windows', 'list_apps', 'list_windows'])
  })

  it('does not launch, choose the first matching app or redirect to a different window', async () => {
    const windows = [3, 5].map(window_id => ({ pid: 44, window_id, app_name: 'Notes', title: 'Note ' + window_id }))
    const use = vi.fn<ComputerUse>(async () => ({ content: [], structuredContent: { windows } }))
    const { js } = session(undefined, use)
    expect((await js('await cua.getApp("Missing")')).error).toContain('not open')
    expect((await js('await cua.getApp("Notes")')).error).toContain('unique window')
    expect((await js('await cua.getApp({ windowId: 8 })')).error).toContain('not open')
    expect(said(await js('(await cua.getApp({ windowId: 5 })).title'))).toBe('Note 5')
    expect(use.mock.calls.every(([tool]) => tool === 'list_apps' || tool === 'list_windows')).toBe(true)
  })

  it.each([0, 500])('never dispatches desktop input, including after a fresh read or a retry (offset %i)', async x => {
    const bounds = { x: 0, y: 0, width: 400, height: 250 }
    const target = { pid: 44, window_id: 3, app_name: 'Notes', title: 'Document', z_index: 1, is_on_screen: true, bounds }
    const top = { ...target, window_id: 4, z_index: 2, bounds: { ...bounds, x } }
    const use = vi.fn<ComputerUse>(async tool => {
      if (tool === 'list_apps' || tool === 'list_windows') return { content: [], structuredContent: { windows: [top, target] } }
      if (tool === 'get_window_state') return {
        content: [{ type: 'text', text: '- [1] AXTextField "Document"' }], structuredContent: { snapshot_id: 's' },
      }
      return { isError: true, content: [], structuredContent: {
        code: 'target_occluded', covering_window: 4, covering_bounds: bounds, screen_point: [30, 20],
      } }
    })
    const { js } = session(undefined, use)
    expect(said(await js('var win = await cua.getApp({ windowId: 3 }); await win.getAXState()'))).toContain('Document')
    use.mockClear()
    const actions = [
      'click([30,20])', 'click(1)', 'click(1,{clickCount:2})', 'click([30,20],{mouseButton:"right"})',
      'drag([30,20],[50,40])', 'scroll(null,"down")', 'setValue(1,"a")', 'typeText("a")',
      'paste([30,20],"x")', 'pressKey("Enter")', 'pressKey(1,"Meta+Enter")', 'pressKey([30,20],"Return")',
      'answerDialog(true)', 'close()', 'selectText(1,"x")', 'goto("https://example.com")', 'click([30,20])',
    ]
    for (const action of actions) {
      expect((await js('await win.' + action)).error, action).toMatch(/read-only.*Nothing was sent/)
    }
    expect(use).not.toHaveBeenCalled()
    await js('await win.getAXState({ disableDiffing: true })')
    use.mockClear()
    expect((await js('await win.pressKey("Enter")')).error).toContain('read-only')
    expect(use).not.toHaveBeenCalled()
  })

  it('never treats a native field read as permission to submit, even after the value changes back', async () => {
    let field = 'FORM'
    const use = vi.fn<ComputerUse>(async tool => tool === 'get_window_state'
      ? { content: [{ type: 'text', text: '- [1] AXTextField "' + field + '"' }], structuredContent: { snapshot_id: 's' } }
      : { content: [], structuredContent: { windows: [{ pid: 44, window_id: 3, app_name: 'Notes' }] } })
    const { js } = session(undefined, use)
    expect((await js('var app = await cua.getApp("Notes")')).error).toBeUndefined()
    for (field of ['FORM', 'FORMH', 'FORM', '••••']) {
      expect(said(await js('await app.getAXState({ disableDiffing: true })'))).toContain(field)
      use.mockClear()
      expect((await js('await app.pressKey("Enter")')).error).toContain('read-only')
      expect(use).not.toHaveBeenCalled()
    }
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
    expect(await told('Background minimized launch is unavailable. Launch without start_minimized only when asked.')).not.toContain('start_minimized')
    expect(await told('No screenshot frame for window 6: call get_window_state(pid:2, window_id:6) and take x,y from that image.')).toMatch(/call getScreenshot\(\) and take/)
    expect(await told('element_outside_target_window; take a fresh get_window_state snapshot')).toMatch(/fresh getAXState\(\) snapshot/)
    // The agent gets every line of a refusal, not only the first.
    const both = await told('Background click was refused.\nIf it did not land, re-call with delivery_mode:"foreground".')
    expect(both).toMatch(/^Error: Background click was refused\.\nNever bring the window forward/)
    expect(both).not.toMatch(/delivery_mode/)
  })

  it('reads an app’s own popup while it is open, and the window again after', async () => {
    const bounds = { x: 200, y: 400, width: 480, height: 352 }
    const main = { window_id: 3, pid: 44, app_name: 'Telegram', title: 'Telegram', layer: 0, z_index: 0, is_on_screen: true, bounds }
    const menu = { window_id: 9, pid: 44, title: '', layer: 1000, z_index: 1, is_on_screen: true, bounds: { x: 216, y: 480, width: 202, height: 132 } }
    let popups: object[] = [menu, { ...menu, window_id: 11, layer: 1000, z_index: 2, bounds: { ...menu.bounds, height: 18 } }, { ...menu, window_id: 12, layer: 3, z_index: 3 }]
    const use = vi.fn<ComputerUse>(async (tool, args) => ({ content: tool === 'get_window_state' ? [{ type: 'text', text: `part of ${args.window_id}` }, { type: 'image', data: 'cG5n', mimeType: 'image/png' }] : [{ type: 'text', text: tool }],
      structuredContent: tool === 'get_window_state' ? { snapshot_id: `s${args.window_id}` } : { windows: 'pid' in args ? [main, ...popups] : [main] } }))
    const { js } = session(undefined, use)
    const sent = () => use.mock.calls.filter(([tool]) => tool === 'get_window_state').map(([tool, args]) => [tool, args.window_id ?? args.element_token, args.x])
    await js('var app = await cua.getApp("Telegram")')
    // The tooltip and the floating panel are not what the app is asking about; the menu is.
    expect(said(await js('await app.getAXState()'))).toBe('A popup of this app is open over the window. This is the popup:\npart of 9')
    await js('await app.getScreenshot()')
    expect(sent()).toEqual([['get_window_state', 9, undefined], ['get_window_state', 9, undefined]])
    popups = []
    use.mockClear()
    expect((await js('await app.click([60, 49])')).error).toContain('read-only')
    expect(use).not.toHaveBeenCalled()
    expect(said(await js('await app.getAXState()'))).toBe('part of 3')
    expect(sent()).toEqual([['get_window_state', 3, undefined]])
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
    use.mockClear()
    expect((await js('await app.click(7)')).error).toContain('read-only')
    expect(use).not.toHaveBeenCalled()
  })

  it('reads a sheet in front of the window, sends a file panel nothing by point, and leaves another window alone', async () => {
    const bounds = { x: 200, y: 400, width: 480, height: 452 }
    const main = { window_id: 3, pid: 44, app_name: 'Notes', title: 'Notes', layer: 0, z_index: 0, is_on_screen: true, bounds }
    const panel = { ...main, window_id: 9, title: 'Open', z_index: 1, bounds: { x: 0, y: 460, width: 880, height: 448 } }
    let other = '- [0] AXWindow "Another note"'
    // The window's own parts hold its sheet, at the sheet's place on the screen.
    const held = [{ role: 'AXSheet', frame: { x: panel.bounds.x, y: panel.bounds.y, w: panel.bounds.width, h: panel.bounds.height } }]
    const use = vi.fn<ComputerUse>(async (tool, args) => ({ content: [{ type: 'text', text: tool === 'get_window_state' && args.window_id === 9 ? other : tool }],
      structuredContent: tool === 'get_window_state' ? { snapshot_id: `s${args.window_id}`, ...(args.tree_format ? { elements: held } : {}) } : { windows: 'pid' in args ? [main, panel] : [main] } }))
    const first = session(undefined, use)
    expect(said(await first.js('var app = await cua.getApp("Notes"); await app.getAXState()'))).not.toMatch(/system file panel/)

    other = '- [0] AXSheet (open) [id=open-panel actions=[raise]]'
    use.mockClear()
    const { js } = session(undefined, use)
    expect(said(await js('var app = await cua.getApp("Notes"); await app.getAXState()'))).toMatch(/system file panel[\s\S]*AXSheet/)
    use.mockClear()
    for (const action of ['click([60, 49])', 'click(4)', 'pressKey(null, "Escape")']) {
      expect((await js('await app.' + action)).error).toContain('read-only')
    }
    expect(use).not.toHaveBeenCalled()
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
    expect(use.mock.calls.filter(([, args]) => args.tree_format)).toHaveLength(1)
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
      return outline
    }
    const theirs = { ...panel, window_id: 10, z_index: 2 }
    expect(await run([panel, theirs], [panel])).toContain('AXWindow "3"')
    const alert = { ...panel, window_id: 11, title: '', z_index: 2, bounds: { x: 310, y: 560, width: 260, height: 180 } }
    expect(await run([panel, alert], [panel, alert])).toContain('AXSheet of 11')
  })

  it('says why there is no software to work, and still lists the tabs', async () => {
    const state = said(await session().js('await cua.getState()'))
    expect(state).toContain('No Computer Use here')
    expect(state).toContain('A page')
  })
})
