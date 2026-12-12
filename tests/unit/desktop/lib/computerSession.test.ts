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

  it('works this computer’s software with the same words, numbered by its last read', async () => {
    const use = vi.fn<ComputerUse>(async tool => ({ content: [{ type: 'text', text: tool }], structuredContent: tool === 'get_window_state' ? { snapshot_id: 's7' }
      : { windows: [{ window_id: 3, pid: 44, app_name: 'Notes', title: 'Shopping', layer: 0, is_on_screen: true }, { window_id: 9, pid: 44, title: 'A menu', layer: 101 }] } }))
    const { js } = session(undefined, use)
    expect(said(await js('(await cua.getState()).apps'))).toContain("[ { app: 'Notes', title: 'Shopping', windowId: 3 } ]")
    expect((await js('var notes = await cua.getApp("Notes"); await notes.click(5)')).error).toMatch(/Read getAXState/)
    await js('await notes.getAXState(); await notes.click(5); await notes.pressKey(null, "Meta+Enter"); await notes.typeText(6, "tea"); await notes.getAXState()')
    expect(use.mock.calls.slice(1).map(([tool, args]) => [tool, args])).toEqual([
      ['launch_app', { name: 'Notes' }], ['get_window_state', { pid: 44, window_id: 3, include_screenshot: false }],
      ['click', { element_token: 's7:5' }], ['hotkey', { pid: 44, window_id: 3, keys: ['cmd', 'return'] }], ['type_text', { element_token: 's7:6', text: 'tea' }],
      ['get_window_state', { pid: 44, window_id: 3, include_screenshot: false, since: 'latest' }],
    ])
    expect((await js('await notes.goto("https://example.com")')).error).toMatch(/Only a web page/)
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
    expect(await told('Background minimized launch is unavailable. Launch without start_minimized only when asked.')).toMatch(/Start it from your shell/)
    expect(await told('No screenshot frame for window 6: call get_window_state(pid:2, window_id:6) and take x,y from that image.')).toMatch(/call getScreenshot\(\) and take/)
    expect(await told('element_outside_target_window; take a fresh get_window_state snapshot')).toMatch(/fresh getAXState\(\) snapshot/)
  })

  it('says why there is no software to work, and still lists the tabs', async () => {
    const state = said(await session().js('await cua.getState()'))
    expect(state).toContain('No Computer Use here')
    expect(state).toContain('A page')
  })
})
