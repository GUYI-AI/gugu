// @vitest-environment jsdom
import { rpcQuery } from '../../../support/rpcQuery'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hostAppFrame } from '../../../../apps/desktop/src/components/appSlot/phoneAppHost'
import { phoneApps } from '../../../../apps/desktop/src/components/appSlot/phoneApps'
import { installedExtensions } from '../../../../apps/desktop/src/session/renderer/features/extensions/installed-extensions'
import { APP_FRAME_MARKER } from '../../../../apps/desktop/src/session/shared/extensions/app-runtime-protocol'

/**
 * Pins what the phone host answers an App page in a chat (no session, no computer) for its own data folder, its program
 * and a verb no host knows — before the frame handler (`hostAppFrame`) is split into module functions (card C3-06).
 * In a chat the data folder is the phone's own (`phoneApps.data`), and a phone runs no program.
 */

const ORIGIN = 'https://notes.acct.apps.gugu.invalid'
const auth = vi.hoisted(() => ({ token: `h.${Buffer.from(JSON.stringify({ sub: '0a000000-0000-4000-8000-0000000000aa' })).toString('base64url')}.s` }))
vi.mock('../../../../apps/desktop/src/lib/sessionPublication', () => ({ observeRendererSession: () => () => {}, getRendererAccessToken: () => auth.token }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readDisplayIdentities: async () => [] }))
vi.mock('@gugu/core/cloud/supabase', () => ({
  createGuguSupabaseClient: () => {
    const query = { select: () => query, eq: () => query, in: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }) }
    return { from: () => query, rpc: rpcQuery(async () => ({ data: [], error: null })) }
  },
}))

let frame: HTMLIFrameElement
let posted: ReturnType<typeof vi.fn>
let host: ReturnType<typeof hostAppFrame>
beforeEach(() => {
  installedExtensions.set(['phone'], { extensions: [], invalid: [] } as never)
  frame = document.createElement('iframe')
  frame.src = `${ORIGIN}/index.html`
  document.body.appendChild(frame)
  posted = vi.fn()
  Object.defineProperty(frame.contentWindow!, 'postMessage', { value: posted, configurable: true })
  host = hostAppFrame(frame, { extensionId: 'notes', tabId: 'app-page:notes.index', tabName: 'notes', chatId: '0b000000-0000-4000-8000-0000000000aa', capabilities: [], locale: 'en-US', themeMode: 'light' }, {
    showMessage: vi.fn(),
    showSession: () => ({ shown: true }),
    openWith: vi.fn(),
    chrome: vi.fn(),
  })
  window.dispatchEvent(new MessageEvent('message', { data: { m: APP_FRAME_MARKER, t: 'hello' }, source: frame.contentWindow, origin: ORIGIN }))
})
afterEach(() => {
  host.dispose()
  frame.remove()
  vi.restoreAllMocks()
})

let nextId = 1
/** One call from the App's page, as its runtime makes it, and the host's answer to it. */
async function call(method: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = nextId++
  window.dispatchEvent(new MessageEvent('message', { data: { m: APP_FRAME_MARKER, t: 'call', id, method, args }, source: frame.contentWindow, origin: ORIGIN }))
  await vi.waitFor(() => expect(posted.mock.calls.some(([message]) => (message as { id?: number }).id === id)).toBe(true))
  return posted.mock.calls.find(([message]) => (message as { id?: number }).id === id)![0] as Record<string, unknown>
}

describe('an App page in a chat on the phone: its data folder is the phone\'s own', () => {
  it('readData reads its path from the phone, by the App\'s id; no path reads ""', async () => {
    const read = vi.spyOn(phoneApps.data, 'read').mockResolvedValue('{"a":1}' as never)
    expect(await call('readData', { path: 'a.json' })).toMatchObject({ ok: true, value: '{"a":1}' })
    expect(read).toHaveBeenLastCalledWith('notes', 'a.json')
    await call('readData', {})
    expect(read).toHaveBeenLastCalledWith('notes', '')
  })

  it('listData lists its path; no path lists "."', async () => {
    const list = vi.spyOn(phoneApps.data, 'list').mockResolvedValue(['a.json'] as never)
    expect(await call('listData', {})).toMatchObject({ ok: true, value: ['a.json'] })
    expect(list).toHaveBeenLastCalledWith('notes', '.')
  })

  it('writeData writes a string; anything else is refused as invalid and nothing is written', async () => {
    const write = vi.spyOn(phoneApps.data, 'write').mockResolvedValue(undefined as never)
    expect(await call('writeData', { path: 'a.json', content: '{}' })).toMatchObject({ ok: true })
    expect(write).toHaveBeenLastCalledWith('notes', 'a.json', '{}')
    write.mockClear()
    expect(await call('writeData', { path: 'a.json', content: 1 })).toMatchObject({ ok: false, code: 'invalid', message: 'content must be a string' })
    expect(write).not.toHaveBeenCalled()
  })
})

describe('what a phone does not do is refused in words the App can branch on', () => {
  it('callProgram in a chat: invalid, a phone runs no program', async () => {
    const answer = await call('callProgram', { name: 'x' })
    expect(answer).toMatchObject({ ok: false, code: 'invalid' })
    expect(String(answer.message)).toMatch(/^Not available on the phone: callProgram/)
  })

  it('a verb no host knows: invalid, named', async () => {
    expect(await call('noSuchVerb', {})).toMatchObject({ ok: false, code: 'invalid', message: 'Unknown method: noSuchVerb' })
  })
})
