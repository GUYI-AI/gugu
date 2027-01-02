// @vitest-environment jsdom
import { rpcQuery } from '../../../support/rpcQuery'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { followRendererSession } from '../../../../apps/desktop/src/lib/replica'
import { hostAppFrame } from '../../../../apps/desktop/src/components/appSlot/phoneAppHost'
import { phoneApps } from '../../../../apps/desktop/src/components/appSlot/phoneApps'
import { files } from '../../../../apps/desktop/src/components/appSlot/phoneHostState'
import { platform } from '../../../../apps/desktop/src/platform'
import { installedApps } from '../../../../apps/desktop/src/session/renderer/features/apps/installed-apps'
import { APP_FRAME_MARKER } from '../../../../apps/desktop/src/session/shared/extensions/app-runtime-protocol'

/**
 * Pins what the phone host answers an App page in a chat (no session, no computer) for its data folder, program and
 * file actions before the frame handler (`hostAppFrame`) is split into module functions.
 * In a chat the data folder is the phone's own (`phoneApps.data`), and a phone runs no program.
 */

const ORIGIN = 'https://notes.acct.apps.gugu.invalid'
const CHAT = '0b000000-0000-4000-8000-0000000000aa'
const REF = { chat: CHAT, id: '0c000000-0000-4000-8000-0000000000aa' }
const applyHostAction = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/connection', () => import('../../../support/quietConnection'))
vi.mock('../../../../apps/desktop/src/session/renderer/features/apps/host-action-handlers', () => ({
  applyAppHostAction: applyHostAction,
}))
const auth = vi.hoisted(() => ({ token: `h.${Buffer.from(JSON.stringify({ sub: '0a000000-0000-4000-8000-0000000000aa' })).toString('base64url')}.s` }))
const signedIn = vi.hoisted(() => ({ id: null as string | null }))
const told = vi.hoisted(() => vi.fn())
const reader = { accountId: 'first', actorId: 'first' }
vi.mock('../../../../apps/desktop/src/lib/files/fileAccess', async (original) => ({ ...await original<object>(), tellFileSaved: told }))
vi.mock('../../../../apps/desktop/src/lib/sessionPublication', () => ({ observeRendererSession: () => () => {}, getRendererSession: () => signedIn.id ? { user: { id: signedIn.id } } : null, getRendererAccessToken: () => auth.token }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readDisplayIdentities: async () => [] }))
vi.mock('@gugu/core/cloud/supabase', () => ({
  createGuguSupabaseClient: () => {
    const query = { select: () => query, eq: () => query, in: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }) }
    return { rest: {}, from: () => query, rpc: rpcQuery(async () => ({ data: [], error: null })) }
  },
}))

let frame: HTMLIFrameElement
let posted: ReturnType<typeof vi.fn>
let host: ReturnType<typeof hostAppFrame>
const openWith = vi.fn()
const peek = vi.fn()
beforeEach(() => {
  followRendererSession('SIGNED_IN', 'me')
  applyHostAction.mockReset()
  openWith.mockReset()
  peek.mockReset()
  installedApps.set(['phone'], { extensions: [], invalid: [] } as never)
  frame = document.createElement('iframe')
  frame.src = `${ORIGIN}/index.html`
  document.body.appendChild(frame)
  posted = vi.fn()
  Object.defineProperty(frame.contentWindow!, 'postMessage', { value: posted, configurable: true })
  host = hostAppFrame(frame, { extensionId: 'notes', tabId: 'app-page:notes.index', tabName: 'notes', chatId: CHAT, capabilities: ['files:read'], locale: 'en-US', themeMode: 'light' }, {
    showMessage: vi.fn(),
    showSession: () => ({ shown: true }),
    openWith,
    peek,
    chrome: vi.fn(),
  })
  hello()
})
afterEach(() => {
  host.dispose()
  frame.remove()
  vi.restoreAllMocks()
})

let nextId = 1
function hello() {
  window.dispatchEvent(new MessageEvent('message', { data: { m: APP_FRAME_MARKER, t: 'hello' }, source: frame.contentWindow, origin: ORIGIN }))
}

/** One call from the App's page, as its runtime makes it, and the host's answer to it. */
async function call(method: string, args: Record<string, unknown>, gesture = false): Promise<Record<string, unknown>> {
  const id = nextId++
  window.dispatchEvent(new MessageEvent('message', { data: { m: APP_FRAME_MARKER, t: 'call', id, method, args, gesture }, source: frame.contentWindow, origin: ORIGIN }))
  await vi.waitFor(() => expect(posted.mock.calls.some(([message]) => (message as { id?: number }).id === id)).toBe(true))
  return posted.mock.calls.find(([message]) => (message as { id?: number }).id === id)![0] as Record<string, unknown>
}

it('passes the native body and title scales alongside the App frame theme', async () => {
  window.__guguFontScale = 1.8
  try {
    host.update({ extensionId: 'notes', tabId: 'app-page:notes.index', tabName: 'notes', chatId: null, capabilities: ['files:read'], locale: 'en-US', themeMode: 'light' })
    const reply = await call('getContext', {})
    expect(reply.ok, String(reply.message ?? '')).toBe(true)
    expect(reply).toMatchObject({
      ok: true, value: { themeMode: 'light', typographyScale: { body: 1.8, title: 1.25 } },
    })
  } finally {
    delete window.__guguFontScale
  }
})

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

describe('file actions from an App page in a phone chat', () => {
  it('saves a single text file under its own name and returns the save result', async () => {
    const source = vi.spyOn(files, 'downloadSource').mockResolvedValue({ id: 'item', kind: 'text', name: 'notes.txt', text: 'hello', actor: reader })
    const save = vi.spyOn(platform, 'saveFile').mockResolvedValueOnce({ saved: true }).mockResolvedValueOnce({ saved: false })

    expect(await call('filesDownload', { ref: REF }, true)).toMatchObject({ ok: true, value: true })
    expect(source).toHaveBeenCalledWith({ pageId: host.pageId, extensionId: 'notes', itemId: null }, { ref: REF })
    expect(save).toHaveBeenCalledWith(new Blob(['hello'], { type: 'text/plain;charset=utf-8' }), 'notes.txt', expect.anything(), expect.any(AbortSignal), expect.any(Function))
    expect(await call('filesDownload', { ref: REF }, true)).toMatchObject({ ok: true, value: false })
  })

  it('records a save for the account that read the file, and not at all once another one is signed in', async () => {
    const text = { id: 'item', kind: 'text' as const, name: 'notes.txt', text: 'hello', actor: reader }
    const source = vi.spyOn(files, 'downloadSource').mockResolvedValue(text)
    const save = vi.spyOn(platform, 'saveFile').mockResolvedValue({ saved: true })
    signedIn.id = 'first'
    await call('filesDownload', { ref: REF }, true)
    expect(told.mock.calls).toEqual([[{ item_id: 'item' }, reader]])
    told.mockClear()
    // Signed in as another one while the save sheet is open.
    save.mockImplementationOnce(async () => { signedIn.id = 'second'; return { saved: true } })
    await call('filesDownload', { ref: REF }, true)
    expect(told).not.toHaveBeenCalled()
    // And while the text is still being read, before the exit is reached.
    signedIn.id = 'first'
    source.mockImplementationOnce(async () => { signedIn.id = 'second'; return text })
    expect(await call('filesDownload', { ref: REF }, true)).toMatchObject({ ok: true, value: true })
    expect(told).not.toHaveBeenCalled()
    signedIn.id = null
  })

  it('does the same for several files handed to the share sheet', async () => {
    const text = { id: 'item', kind: 'text' as const, name: 'notes.txt', text: 'hello', actor: reader }
    const source = vi.spyOn(files, 'downloadSource').mockResolvedValue(text)
    const share = vi.spyOn(platform, 'shareToApps').mockResolvedValue(undefined as never)
    const before = platform.capabilities.shareToApps
    Object.assign(platform.capabilities, { shareToApps: true })
    try {
      signedIn.id = 'first'
      await call('filesDownload', { refs: [REF, REF] }, true)
      expect(told.mock.calls).toEqual([[{ item_id: 'item' }, reader], [{ item_id: 'item' }, reader]])
      told.mockClear()
      source.mockImplementationOnce(async () => { signedIn.id = 'second'; return text })
      expect(await call('filesDownload', { refs: [REF, REF] }, true)).toMatchObject({ ok: true, value: 2 })
      expect(share).toHaveBeenCalledTimes(2)
      expect(told).not.toHaveBeenCalled()
    } finally {
      Object.assign(platform.capabilities, { shareToApps: before })
      signedIn.id = null
    }
  })

  it('refuses an empty bulk download before reading a file', async () => {
    const source = vi.spyOn(files, 'downloadSource')
    expect(await call('filesDownload', { refs: [] }, true)).toMatchObject({
      ok: false, code: 'invalid', message: 'files.download(files): give one file or more',
    })
    expect(source).not.toHaveBeenCalled()
  })

  it('opens a plain chat file by id through the host action with the frame binding', async () => {
    const mayName = vi.spyOn(files, 'mayName').mockImplementation(() => {})
    expect(await call('filesOpenWith', { ref: REF, fileName: 'folder/notes.txt', intent: 'newTab', at: { lines: '2' } }, true))
      .toMatchObject({ ok: true, value: undefined })
    expect(mayName).toHaveBeenCalledWith({ pageId: host.pageId, extensionId: 'notes', itemId: null }, REF.id, 'opening')
    expect(applyHostAction).toHaveBeenCalledWith({
      origin: { pageId: null, extensionId: 'notes', sessionId: null, tabId: 'app-page:notes.index', chatId: CHAT },
      action: { kind: 'openChatFile', itemId: REF.id, chatId: CHAT, intent: 'newTab', fileName: 'notes.txt', at: { lines: '2' } },
    })
    expect(openWith).not.toHaveBeenCalled()
  })

  it('opens a named file in the slot or peeks beside it, with the same target and opener choice', async () => {
    const ref = { chat: CHAT, name: 'notes.txt' }
    const target = {
      chatId: CHAT, itemId: REF.id, name: ref.name, typedName: ref.name,
      file: { document: false, contentType: 'text/plain', size: 5, readOnly: false },
    }
    const open = vi.spyOn(files, 'openTarget').mockResolvedValue(target)
    const detail = { ...target, choice: { kind: 'none' }, intent: 'navigate' }

    expect(await call('filesOpenWith', { ref, viewState: { line: 2 } }, true)).toMatchObject({ ok: true })
    expect(open).toHaveBeenCalledWith({ pageId: host.pageId, extensionId: 'notes', itemId: null }, { ref })
    expect(openWith).toHaveBeenCalledWith({ ...detail, viewState: { line: 2 } })
    expect(await call('filesOpenWith', { ref, peek: true }, true)).toMatchObject({ ok: true })
    expect(peek).toHaveBeenCalledWith({ kind: 'chat', detail })
    expect(openWith).toHaveBeenCalledTimes(1)
  })
})

describe('phone app file watches', () => {
  const watch = { watchId: 'notes-watch', place: { chat: CHAT } }
  const change = [{ chatId: CHAT, itemIds: [REF.id] }]

  it('rejects a duplicate subscription and stops reads when it is removed', async () => {
    vi.spyOn(files, 'resourceChat').mockResolvedValue(CHAT)
    const read = vi.spyOn(files, 'groupChange').mockResolvedValue({ entries: [], gone: [] })
    expect(await call('filesWatch', watch)).toMatchObject({ ok: true })
    expect(await call('filesWatch', watch)).toMatchObject({ ok: false, code: 'invalid', message: 'This file watch is already registered' })
    await host.filesChanged(change)
    expect(read).toHaveBeenCalledTimes(1)

    expect(await call('filesWatch', { ...watch, on: false })).toMatchObject({ ok: true })
    await host.filesChanged(change)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('drops a pending subscription if a new document starts while the chat is being resolved', async () => {
    const chat = Promise.withResolvers<string>()
    const resourceChat = vi.spyOn(files, 'resourceChat').mockReturnValue(chat.promise)
    const read = vi.spyOn(files, 'groupChange')

    const reply = call('filesWatch', watch)
    expect(resourceChat).toHaveBeenCalledWith(CHAT)
    hello()
    chat.resolve(CHAT)
    expect(await reply).toMatchObject({ ok: true })
    await host.filesChanged(change)
    expect(read).not.toHaveBeenCalled()
  })
})
