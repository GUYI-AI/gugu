// @vitest-environment jsdom
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_TOOL_DEFS } from '../../../../apps/desktop/electron/mcp/gugu-app-tool'
import { WIDGET_SEND_ARGS } from '../../../../apps/desktop/electron/mcp/gugu-widget-tool'
import { appTemplate } from '../../../../apps/desktop/electron/session/main/core/apps/app-templates'
import { loadPage } from '../../../../apps/desktop/src/session/app-runtime/fake-file-service'
import { toolsOf } from '../../../../apps/desktop/src/session/app-runtime/tools-host'
import { HOST_ELEMENTS } from '../../../../apps/desktop/src/session/app-runtime/ui/ui-elements'
import { appListingProblems } from '../../../../apps/desktop/src/session/shared/extensions/app-listing'
import { appRuntimeScriptTag, APP_RUNTIME_GLUE_MODULE } from '../../../../apps/desktop/src/session/shared/extensions/app-runtime-protocol'
import { EXTENSION_API_VERSION } from '../../../../apps/desktop/src/session/shared/extensions/bridge-protocol'
import { safeParseExtensionManifest } from '../../../../apps/desktop/src/session/shared/extensions/manifest'
import { exampleOf, pageFiles, readPage, topicOfPage } from './appGuideTables'

// Every page's example runs here as an App runs it: its HTML and script over a stand-in `gugu`, its live file over the real
// runtime and a small file service, its tools as gugu's tool host reads them, its manifest and its calls by the schemas the
// product checks them with. A page without a run here turns this red.

const examples = new Map(pageFiles().map((file) => [topicOfPage(file), exampleOf(readPage(file))]))
const ME = 'user:a'
const CHAT = '3f1c2a9e-5b7d-4c1e-9a52-0d6f8b7e4a11'
type Gugu = Record<string, unknown>
const $ = <E extends HTMLElement = HTMLInputElement>(selector: string) => document.querySelector<E>(selector)!
const texts = (selector: string) => [...document.querySelectorAll(selector)].map((node) => node.textContent!.trim())
const shows = (check: () => void) => vi.waitFor(check, { timeout: 3000 })
const refusal = (code: string, message = code, detail?: unknown) => Object.assign(new Error(message), { code, detail })
const off = () => undefined

let pushContext: (context: object) => void
const reportError = vi.fn(async (_message: string) => undefined)
const temporary: string[] = []
function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'app-guide-'))
  temporary.push(dir)
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return dir
}

/** Runs a page of an example as an App page runs: its HTML, then its script, over this `gugu`. No HTML: the chat App's template. */
async function run(topic: string, gugu: Gugu, html = 'main.html') {
  const files = examples.get(topic)!
  const page = files[html] ?? appTemplate('group-json', { id: 'guide', name: 'Guide' }).files['main.html']!
  expect(page, 'the sandbox runs no inline script').not.toMatch(/<script(?![^>]*\bsrc=)|\son\w+=/)
  const given = { reportError, onContextChanged: () => off, ...gugu }
  vi.stubGlobal('gugu', given)
  // ui.js read the context when it loaded; this page's comes as the host pushes a new one.
  pushContext(await (given as { getContext?: () => Promise<object> }).getContext?.() ?? {})
  document.body.innerHTML = page
  let script = files[/<script type="module" src="([\w.]+)"/.exec(page)![1]!]!
  let glue: unknown = null
  const wanted = new RegExp(`^import (\\{.*\\}) from '${APP_RUNTIME_GLUE_MODULE}'.*$`, 'm')
  if (wanted.test(script)) {
    vi.resetModules()
    glue = await import('../../../../apps/desktop/src/session/app-runtime/glue-entry')
    script = script.replace(wanted, 'const $1 = glue')
  }
  const AsyncFunction = (async () => undefined).constructor as new (...code: string[]) => (glue: unknown) => Promise<void>
  await new AsyncFunction('glue', script)(glue)
}

type Live = { data: Record<string, Record<string, unknown>>; text: string; toJSON(): Record<string, Record<string, unknown>>; entry: { id: string } }
/** A chat's file over the real runtime: what the page opens, and the same file as someone else sees it (`other`). */
async function live(content: object | string, context: object = {}) {
  const page = await loadPage<Live>(typeof content === 'string' ? 'text' : 'json')
  const other = await page.open()
  if (typeof content === 'string') {
    page.service.write('item-1@1', content)
    await shows(() => expect(other.text).toBe(content))
  } else Object.assign(other.data, content)
  const gugu = {
    ...page.gugu, reportError,
    getContext: async () => ({ locale: 'en', chat: { id: CHAT, name: 'Trip', kind: 'group' }, file: { id: 'item-1', chat: CHAT }, ...context }),
  } as Gugu & { files: Record<string, unknown> }
  return { ...page, gugu, other }
}

/** An example's tools as gugu serves them, with the modules it imports of its own. */
async function tools(topic: string, others: Record<string, string> = {}, name = 'tools.js') {
  const url = (code: string) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
  const code = examples.get(topic)![name]!.replace(/ from '\.\/([\w.]+)'/g, (_, file: string) => ` from '${url(others[file]!)}'`)
  return toolsOf(await import(/* @vite-ignore */ url(code)) as Record<string, unknown>, name)
}
const call = { agent: 'user:bot', session: 'session:1', signal: new AbortController().signal }

const entry = (name: string, more: object = {}) => ({ id: name, chat: CHAT, name, displayName: name, contentType: 'image/png', updatedAt: '2026-12-10T08:00:00Z', ...more })
const context = (more: object = {}) => async () => ({ locale: 'en', chat: { id: CHAT, name: 'Trip', kind: 'group' }, ...more })

const runs: Record<string, () => Promise<void>> = {
  async 'apps'() {
    const { gugu, other } = await live({ question: 'Lunch on Friday?', options: ['Noodles', '<b>Rice</b>'] })
    await run('apps', gugu)
    expect($('h2').textContent).toBe('Lunch on Friday?')
    $('[data-vote="<b>Rice</b>"]').click()
    await shows(() => expect(texts('#shared small')).toEqual(['0', '1']))
    expect(other.toJSON().votes).toEqual({ [ME]: '<b>Rice</b>' })
  },
  async 'apps/ui'() {
    await run('apps/ui', {})
    expect($('#count').textContent).toBe('0 coming')
    $('input').value = '<b>tea</b>'
    $('form').dispatchEvent(new Event('submit', { cancelable: true }))
    expect(texts('#people li strong')).toEqual(['<b>tea</b>'])
    expect($('#count').textContent).toBe('1 coming')
  },
  async 'apps/ui/components'() {
    const files = [{ name: 'report.pdf', by: 'user:lin', at: new Date(Date.now() - 180_000).toISOString() }]
    const callProgram = vi.fn(async () => ({ structuredContent: { files } }))
    await run('apps/ui/components', {
      callProgram, chooseDevice: async () => undefined, getContext: context({ device: { id: 'device:mini', name: 'Mini', online: true } }),
      chats: { members: async () => ({ members: [{ id: 'user:lin', name: 'Lin', kind: 'human' }] }) },
    })
    await shows(() => expect($('#files gugu-avatar').shadowRoot!.textContent).toContain('Lin'))
    expect(callProgram).toHaveBeenCalledWith('list_exports', {}, { device: 'device:mini' })
    expect($('#files gugu-file-mark').dataset.fileIcon).toBe('pdf')
    expect($('#files gugu-time').shadowRoot!.textContent).toBe('3 min ago')
    expect($('#none').hidden).toBe(true)
    files.length = 0
    $('#refresh').click()
    await shows(() => expect($('#none').hidden).toBe(false))
    expect($('#none').shadowRoot!.querySelector('svg')).not.toBeNull()
  },
  async 'apps/ui/tab'() {
    let follow: (link: object) => void = off
    const [setTabBadge, writeText, linkTo] = [vi.fn(), vi.fn(), vi.fn(async () => 'gugu://ext/cards')]
    await run('apps/ui/tab', { getContext: context(), setTabBadge, clipboard: { writeText }, linkTo, onLink: (handler: typeof follow) => { follow = handler } })
    expect($('#where').textContent).toBe('Trip')
    expect(setTabBadge).toHaveBeenCalledWith(1)
    follow({ query: { card: 'k2' } })
    expect($('[aria-current]').id).toBe('k2')
    $('#k1 button').click()
    await shows(() => expect(writeText).toHaveBeenCalledWith('gugu://ext/cards'))
    expect(linkTo).toHaveBeenCalledWith({ kind: 'app', query: { card: 'k1' } })
  },
  async 'apps/ui/menus'() {
    const [toast, close] = [vi.fn(), vi.fn()]
    await run('apps/ui/menus', { toast, showContextMenu: async () => 'delete', modal: { open: async () => ({ title: 'Book the bus' }) } })
    $('#new').click()
    await shows(() => expect(texts('#cards li')).toEqual(['Book the bus']))
    $('#cards li').dispatchEvent(new MouseEvent('contextmenu', { cancelable: true }))
    await shows(() => expect(toast).toHaveBeenCalledWith('Card deleted'))
    expect(texts('#cards li')).toEqual([])
    await run('apps/ui/menus', { modal: { close }, getContext: context({ modal: { data: { title: 'Untitled' } } }) }, 'new.html')
    expect($('input').value).toBe('Untitled')
    $('form').dispatchEvent(new Event('submit', { cancelable: true }))
    expect(close).toHaveBeenCalledWith({ title: 'Untitled' })
  },
  async 'apps/ui/markdown'() {
    const { gugu, service } = await live('# Plan')
    const render = vi.fn()
    await run('apps/ui/markdown', { ...gugu, markdown: async () => ({ render }) })
    expect(render).toHaveBeenLastCalledWith($('#page'), '# Plan', expect.objectContaining({ density: 'comfortable' }))
    service.write('item-1@1', '!')
    await shows(() => expect(render).toHaveBeenLastCalledWith($('#page'), '# Plan!', expect.anything()))
  },
  async 'apps/ui/widgets'() {
    const { gugu, other } = await live({ votes: {} }, { widget: { id: 'w1', data: { question: 'Lunch?', options: ['Noodles', 'Rice'] } } })
    const [create, ready] = [vi.fn(async () => ({ id: 'item-1' })), vi.fn()]
    await run('apps/ui/widgets', { ...gugu, ready, files: { ...gugu.files, create } })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ chat: CHAT, name: 'w1.json' }), { votes: {} }, { ifExists: 'use' })
    expect(ready).toHaveBeenCalled()
    $('button[value="Rice"]').click()
    await shows(() => expect(texts('#options button')).toEqual(['Noodles 0', 'Rice 1']))
    expect(other.toJSON()).toEqual({ votes: { [ME]: 'Rice' } })
    expect(WIDGET_SEND_ARGS.safeParse(JSON.parse(examples.get('apps/ui/widgets')!.widget_send!)).error).toBeUndefined()
  },
  async 'apps/ui/settings'() {
    vi.stubEnv('GUGU_APP_SETTINGS', JSON.stringify({ source: 'pubmed', limit: '5' }))
    const search = (await tools('apps/ui/settings')).get('paper_search')!
    expect(await search.run({ words: 'graphs' }, call)).toBe('would ask pubmed for 5 on graphs')
  },
  async 'apps/data'() {
    const { gugu, service } = await live('name,votes\nLin,<b>3</b>')
    await run('apps/data', gugu)
    expect(texts('#rows td')).toEqual(['name', 'votes', 'Lin', '<b>3</b>'])
    service.write('item-1@1', '\nWei,4')
    await shows(() => expect(texts('#rows tr')).toHaveLength(3))
    await run('apps/data', { getContext: context() })
    expect($('#note').textContent).toContain('.csv')
  },
  async 'apps/data/folder'() {
    let entries = [entry('a.png'), entry('notes.md', { contentType: 'text/markdown' }), entry('b.png')]
    let changed = off as () => void
    const remove = vi.fn(async (gone: { id: string }) => { entries = entries.filter(({ id }) => id !== gone.id); changed() })
    await run('apps/data/folder', { getContext: context(), files: { list: async () => entries, canDelete: async () => [true, false], remove, onChanged: (_place: object, handler: () => void) => { changed = handler } } })
    await shows(() => expect(texts('#files strong')).toEqual(['a.png', 'b.png']))
    expect([...document.querySelectorAll('button')].map((button) => button.disabled)).toEqual([false, true])
    $('#files button').click()
    await shows(() => expect(texts('#files strong')).toEqual(['b.png']))
  },
  async 'apps/data/transfer'() {
    URL.createObjectURL = () => 'blob:picture'
    HTMLCanvasElement.prototype.getContext = (() => ({ drawImage: off })) as never
    HTMLCanvasElement.prototype.toBlob = (done) => done(new Blob(['x']))
    const picture = entry('a.png')
    const replace = vi.fn(async () => ({ ...picture, updatedAt: 'later' }))
    const download = vi.fn(async () => { throw refusal('failed', 'The disk is full') })
    const openWith = vi.fn(async () => undefined)
    await run('apps/data/transfer', { getContext: context(), files: { upload: async () => [picture], open: async () => ({ blob: async () => new Blob() }), replace, download, openWith } })
    $('#add').click()
    await shows(() => expect($('#picture').getAttribute('src')).toBe('blob:picture'))
    $('#crop').click()
    await shows(() => expect(replace).toHaveBeenCalledWith(picture, expect.any(Blob), { expectedUpdatedAt: picture.updatedAt }))
    $('#save').click()
    await shows(() => expect($('#error').textContent).toBe('The disk is full'))
    $('#open').click()
    expect(openWith).toHaveBeenCalledWith(expect.objectContaining({ updatedAt: 'later' }))
  },
  async 'apps/data/live'() {
    const { gugu, other } = await live({})
    await run('apps/data/live', gugu)
    $('#controls input').value = 'Book the bus'
    $('#controls input').dispatchEvent(new Event('change'))
    await shows(() => expect(texts('#shared li strong')).toEqual(['Book the bus']))
    other.data.cards.k2 = { title: 'Pay', column: 'todo', at: 1 }
    await shows(() => expect(texts('[data-key="todo-cards"] strong')).toEqual(['Pay', 'Book the bus']))
    $('[data-move="k2"]').click()
    await shows(() => expect(texts('[data-key="done-cards"] strong')).toEqual(['Pay']))
  },
  async 'apps/data/text'() {
    const { gugu, service } = await live('Hello')
    await run('apps/data/text', gugu)
    expect($('#pad').value).toBe('Hello')
    service.write('item-1@1', ' all')
    await shows(() => expect($('#pad').value).toBe('Hello all'))
    $('#pad').value = 'Hello all!'
    $('#pad').dispatchEvent(new Event('input'))
    await shows(() => expect(service.text('item-1@1')).toBe('Hello all!'))
  },
  async 'apps/data/working-copy'() {
    const setTabDirty = vi.fn()
    const writeText = vi.fn(async (_file: object, _text: string) => ({})).mockRejectedValueOnce(refusal('content-changed'))
    await run('apps/data/working-copy', { getContext: context({ file: { id: 'a.log' }, tabId: 't1' }), setTabDirty, files: { readText: async () => ({ content: 'one', truncated: false }), writeText } })
    expect([$('#pad').value, $('#pad').readOnly, $('#save').disabled]).toEqual(['one', false, true])
    $('#pad').value = 'two'
    $('#pad').dispatchEvent(new Event('input'))
    $('#save').click()
    await shows(() => expect($('#note').textContent).toContain('changed on disk'))
    $('#save').click()
    await shows(() => expect(setTabDirty.mock.calls).toEqual([['t1', true], ['t1', false]]))
    expect(writeText).toHaveBeenLastCalledWith({ id: 'a.log' }, 'two')
  },
  async 'apps/data/own'() {
    let saved: string | null = null
    const gugu = { readData: async () => saved, writeData: async (_path: string, content: string) => { saved = content } }
    await run('apps/data/own', gugu)
    $('#play').click()
    expect($('#score').textContent).toBe('1')
    await run('apps/data/own', gugu)
    expect($('#score').textContent).toBe('1')
  },
  async 'apps/data/messages'() {
    const message = (id: string, heading: string) => ({ id, sender: { name: 'Lin' }, text: id, refs: [{ file: 'item-1', at: { heading } }] })
    const search = vi.fn(async ({ before }: { before?: number }) => before ? { messages: [message('old', 'Budget')], next: null } : { messages: [message('new', 'Budget'), message('other', 'Route')], next: 7 })
    const showMessage = vi.fn(async () => undefined)
    await run('apps/data/messages', { getContext: context({ file: { id: 'item-1' } }), messages: { search }, showMessage })
    expect($('#count').textContent).toBe('Discussed 2 times')
    $('#said li:last-child button').click()
    expect(showMessage).toHaveBeenCalledWith('old')
  },
  async 'apps/data/rules'() {
    const setRules = vi.fn(async () => { throw refusal('invalid', 'bad', { reason: 'rules-syntax', line: 2, message: 'expected }' }) })
    await run('apps/data/rules', { getContext: context(), files: { rules: async () => ({ rules: 'match', revision: 3, canEdit: true }), setRules } })
    expect($('#rules').readOnly).toBe(false)
    $('#save').click()
    await shows(() => expect($('#note').textContent).toBe('Line 2: expected }'))
    expect(setRules).toHaveBeenCalledWith({ chat: CHAT }, 'match', { revision: 3 })
  },
  async 'apps/data/cloud'() {
    let heard: (said: object) => void = off
    let left = 1
    const write = vi.fn(async () => { throw refusal('failed', 'sold_out') })
    await run('apps/data/cloud', { cloud: { read: async () => ({ left }), write, on: (_topic: string, _event: string, handler: typeof heard) => { heard = handler } } })
    expect($('#left').textContent).toBe('1 seats left')
    left = 0
    heard({ payload: {} })
    await shows(() => expect($('#left').textContent).toBe('0 seats left'))
    $('#take').click()
    await shows(() => expect($('#error').textContent).toBe('Nothing left.'))
  },
  async 'apps/data/credentials'() {
    const read = vi.fn(async () => ({ status: 200, data: { items: [{ title: 'Fix the tab' }] } })).mockRejectedValueOnce(refusal('unavailable', 'None chosen'))
    await run('apps/data/credentials', { credentials: { read, choose: async () => ({ chosen: true }) } })
    expect([$('#error').textContent, $('#choose').hidden]).toEqual(['None chosen', false])
    $('#choose').click()
    await shows(() => expect(texts('#pulls li')).toEqual(['Fix the tab']))
    expect($('#choose').hidden).toBe(true)
  },
  async 'apps/agents'() {
    const { gugu, other } = await live({ cards: {} })
    vi.stubGlobal('gugu', gugu)
    const answer = await (await tools('apps/agents')).get('add_card')!.run({ board: 'item-1', title: 'Bus' }, call) as { card: string }
    await shows(() => expect(other.toJSON().cards[answer.card]).toMatchObject({ title: 'Bus', by: 'user:bot' }))
  },
  async 'apps/agents/follow'() {
    const { gugu, other } = await live({ cards: { k1: { title: 'Bus' } }, followers: {} })
    const dispatch = vi.fn(async () => ({}))
    vi.stubGlobal('gugu', gugu)
    expect(await (await tools('apps/agents/follow')).get('follow')!.run({ board: 'item-1', card: 'k1' }, call)).toBe('following k1')
    await shows(() => expect(other.toJSON().followers).toEqual({ k1: { 'user:bot': true } }))
    await run('apps/agents/follow', { ...gugu, dispatch })
    $('[data-done="k1"]').click()
    await shows(() => expect(dispatch).toHaveBeenCalledWith('"Bus" is done.', expect.objectContaining({ to: { chat: CHAT, member: 'user:bot' } })))
    await shows(() => expect($('[data-done="k1"]').disabled).toBe(true))
  },
  async 'apps/agents/hand-over'() {
    const { gugu } = await live({ cards: { k1: { title: 'Bus', owner: 'user:lin' } } })
    const dispatch = vi.fn<(text: string, options: object) => Promise<object>>().mockRejectedValueOnce(refusal('not-found')).mockResolvedValue({ to: {} })
    await run('apps/agents/hand-over', { ...gugu, dispatch })
    $('#owner').click()
    await shows(() => expect($('#note').textContent).toBe('They are no longer in this chat.'))
    expect(dispatch.mock.calls[0]![1]).toMatchObject({ to: { chat: CHAT, member: 'user:lin' }, refs: [{ at: { card: 'k1' }, label: 'Bus' }] })
    $('#other').click()
    await shows(() => expect($('#note').textContent).toBe('Sent'))
    expect(dispatch.mock.calls[1]![1]).not.toHaveProperty('to')
    $('#ask').click()
    expect($('#note').textContent).toBe('Choose an agent first')
    $('#helper').value = 'user:bot'
    $('#ask').click()
    await shows(() => expect(dispatch.mock.calls[2]![1]).toMatchObject({ to: { agent: 'user:bot' } }))
  },
  async 'apps/agents/see'() {
    const agents = [{ agentId: 'user:bot', sessionId: 'session:1', title: 'Papers', model: 'm', modelLabel: 'Model M', presentation: { tone: 'running' } }]
    const [stopAgent, showSession] = [vi.fn(async () => undefined), vi.fn(async () => undefined)]
    await run('apps/agents/see', { listAgents: async () => agents, onAgentsChanged: () => off, stopAgent, showSession })
    await shows(() => expect(texts('#agents button')).toEqual(['Papers', 'Stop']))
    $('#agents button').click()
    $('#agents button:last-child').click()
    expect(showSession).toHaveBeenCalledWith('session:1', { peek: true })
    expect(stopAgent).toHaveBeenCalledWith('user:bot')
  },
  async 'apps/agents/history'() {
    const pages = [{ messages: [{ sender: 'agent', text: 'Done' }], nextCursor: 9 }, { messages: [], nextCursor: 4 }, { messages: [{ sender: 'user', text: 'Start' }], nextCursor: null }]
    await run('apps/agents/history', { getContext: context({ workspace: { agentId: 'user:bot' } }), readAgentHistory: async () => pages.shift() })
    expect(texts('#said li')).toEqual(['user: Start', 'agent: Done'])
  },
  async 'apps/agents/binding'() {
    const dispatch = vi.fn(async () => ({}))
    await run('apps/agents/binding', { bindings: { read: async () => ({ state: 'ready', content: '["Call Lin"]' }) }, dispatch })
    expect(texts('#today li')).toEqual(['Call Lin'])
    $('#ask').click()
    expect(dispatch).toHaveBeenCalledWith('Plan my day.', { draft: true, to: { binding: 'main' } })
    await run('apps/agents/binding', { bindings: { read: async () => ({ state: 'unbound' }) } })
    expect($('#note').textContent).toContain('Choose a conversation')
  },
  async 'apps/agents/notify'() {
    const { gugu, other } = await live({ turn: 'user:lin' }, { layout: { visible: false } })
    const notify = vi.fn(async () => undefined)
    await run('apps/agents/notify', { ...gugu, notify, onNotificationClicked: () => off })
    Object.assign(other.data, { turn: ME })
    await shows(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Your move', tag: 'item-1' })))
    expect($('#turn').textContent).toBe('Your move')
  },
  async 'apps/computer'() {
    const callProgram = vi.fn(async () => ({ structuredContent: { free: 42e9 }, content: [] as object[], isError: false }))
    await run('apps/computer', { chooseDevice: async () => undefined, getContext: context({ device: { id: 'device:mini', name: 'Mini', online: true } }), callProgram })
    await shows(() => expect($('#free').textContent).toBe('42 GB free'))
    expect(callProgram).toHaveBeenCalledWith('disk_free', {}, { device: 'device:mini' })
    callProgram.mockRejectedValueOnce(refusal('not-installed'))
    $('#where').dispatchEvent(new Event('change'))
    await shows(() => expect($('#error').textContent).toBe('Install this App on that computer first.'))
  },
  async 'apps/computer/everywhere'() {
    const computers = [{ id: 'device:desk', name: 'Desk', thisComputer: true, online: true, screen: true }, { id: 'device:lab', name: 'Lab', thisComputer: false, online: true, screen: false }]
    const values = new Map<string, unknown>()
    let heard: (value: unknown) => void = off
    const account = {
      get: async (key: string) => values.get(key) ?? null,
      set: async (key: string, value: unknown) => { values.set(key, value); heard(value) },
      watch: (key: string, handler: (value: unknown) => void) => { heard = handler; queueMicrotask(() => handler(values.get(key) ?? null)); return off },
    }
    const data = new Map<string, string>()
    const callProgram = vi.fn(async () => ({ content: [{ type: 'text', text: 'kept' }], isError: false }))
    const gugu = { computers: async () => computers, account, callProgram, readData: async (path: string) => data.get(path) ?? null, writeData: async (path: string, text: string) => void data.set(path, text) }
    await run('apps/computer/everywhere', gugu)
    await shows(() => expect($('#front').textContent).toBe('Notes go nowhere yet'))
    $('#here').click()
    await shows(() => expect($('#front').textContent).toBe('Notes go to Desk'))
    vi.stubGlobal('gugu', gugu)
    const add = (await tools('apps/computer/everywhere')).get('add_note')!
    expect(await add.run({ text: 'Bus' }, call)).toBe('Kept on Desk')
    expect(data.get('notes.json')).toBe('["Bus"]')
    await account.set('front', 'device:lab')
    expect(await add.run({ text: 'Train' }, call)).toBe('Kept on Lab')
    expect(callProgram).toHaveBeenCalledWith('keep_note', { text: 'Train' }, { device: 'device:lab' })
  },
  async 'apps/computer/programs'() {
    const dir = folder({ 'package.json': '{"type":"module"}', 'git.js': examples.get('apps/computer/programs')!['git.js']! })
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Lin', '-c', 'user.email=lin@example.com', ...args], { cwd: dir })
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'Start the trip')
    const program = spawn(process.execPath, [join(dir, 'git.js')], { stdio: ['pipe', 'pipe', 'inherit'] })
    const lines = createInterface({ input: program.stdout })[Symbol.asyncIterator]()
    const ask = async (id: number, method: string, params: object) => {
      program.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      return JSON.parse((await lines.next()).value as string)
    }
    try {
      expect(await ask(1, 'initialize', { protocolVersion: '2025-06-18' })).toMatchObject({ id: 1, result: { protocolVersion: '2025-06-18' } })
      expect((await ask(2, 'tools/list', {})).result.tools[0].name).toBe('last_commits')
      expect((await ask(3, 'tools/call', { name: 'last_commits', _meta: { 'gugu/workspaceRoot': dir } })).result.content[0].text).toContain('Start the trip')
      expect(await ask(4, 'prompts/list', {})).toMatchObject({ id: 4, error: { code: -32601 } })
    } finally {
      program.kill()
    }
  },
  async 'apps/computer/browser-page'() {
    const lease = { id: 'page-1', onClose: () => off, send: async () => ({ result: { value: 'Timetable' } }) }
    const [showTaskPages, mount, taskMessage] = [vi.fn(), vi.fn(async () => ({ close: off })), vi.fn()]
    vi.stubGlobal('gugu', { pages: { acquire: async () => lease }, showTaskPages })
    const own = await tools('apps/computer/browser-page')
    expect(await own.get('open_page')!.run({ url: 'https://example.com' }, call)).toEqual({ title: 'Timetable' })
    expect(showTaskPages).toHaveBeenCalled()
    const callProgram = async (name: string) => ({ content: [{ type: 'text', text: JSON.stringify(await own.get(name)!.run({}, call)) }] })
    await run('apps/computer/browser-page', { callProgram, pages: { mount }, onProgramNotification: () => off, taskMessage })
    await shows(() => expect(mount).toHaveBeenCalledWith($('#page'), 'page-1', expect.anything()))
    $('#pause').click()
    expect(taskMessage).toHaveBeenCalledWith({ intent: 'pause' })
  },
  async 'apps/computer/screen'() {
    let sequence = 0
    const publish = vi.fn(async () => (sequence += 1))
    type Driver = { input(event: object, context: object): Promise<unknown>; close(): Promise<void> }
    let driver: Driver | null = null
    vi.stubGlobal('gugu', { projection: { create: async (given: Driver) => { driver = given; return { id: 'screen-1', publish } } } })
    const own = await tools('apps/computer/screen', { 'device.js': 'export const capture = async () => ({ width: 10, height: 10, data: "" })\nexport const tap = async () => {}\n' })
    expect(await own.get('watch_device')!.run({}, call)).toBe('shown')
    expect(await own.get('current_screen')!.run({}, call)).toEqual({ id: 'screen-1' })
    const at = (frame: number) => ({ signal: call.signal, frame: { sequence: frame, width: 10, height: 10 } })
    const click = { kind: 'pointer', action: 'down', x: 1, y: 1, button: 'left' }
    expect(await driver!.input(click, at(0))).toMatchObject({ status: 'rejected' })
    expect(await driver!.input(click, at(1))).toBeUndefined()
    expect(publish).toHaveBeenCalledTimes(2)
    await driver!.close()
    expect(await own.get('current_screen')!.run({}, call)).toEqual({ id: null })
  },
  async 'apps/computer/surfaces'() {
    let say: (event: object) => void = off
    const [open, close, post] = [vi.fn(), vi.fn(), vi.fn()]
    open.mockImplementation(async () => ({ onEvent: (handler: typeof say) => { say = handler }, close }))
    vi.stubGlobal('gugu', { surfaces: { screen: async () => ({ workArea: { x: 0, y: 25, width: 1440, height: 800 } }), open } })
    const own = await tools('apps/computer/surfaces', { 'work.js': 'export const work = (signal) => new Promise((_, stop) => signal.addEventListener("abort", () => stop(new Error("stopped"))))\n' })
    const filling = own.get('fill_form')!.run({}, call)
    await shows(() => expect(open).toHaveBeenCalled())
    await run('apps/computer/surfaces', { getContext: context({ surface: open.mock.calls[0]![0] }), surfaces: { post } }, open.mock.calls[0]![0].entry)
    expect($('#label').textContent).toBe('Filling the form')
    $('#stop').click()
    say({ type: 'message', message: post.mock.calls[0]![0] })
    await expect(filling).rejects.toThrow('stopped')
    expect(close).toHaveBeenCalled()
  },
  async 'apps/publish'() { /* its manifest, below */ },
  async 'apps/publish/check'() { /* its call, below */ },
  async 'apps/publish/share'() { /* its call, below */ },
  async 'apps/publish/fork'() { /* its calls, below */ },
  async 'apps/publish/market'() {
    const png = new Uint8Array(24)
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const manifest = JSON.parse(examples.get('apps/publish/market')!['manifest.json']!) as { defaultLocale: string }
    const files = /```\nmanifest\.json\n([\s\S]*?)```/.exec(readPage('publish/market.md'))![1]!.trim().split('\n')
    const about = Object.fromEntries(files.flatMap((file) => { const name = /^store\/about(?:\.(.+))?\.md$/.exec(file); return name ? [[name[1] ?? manifest.defaultLocale, 'Plan a trip.']] : [] }))
    const screenshots = files.filter((file) => file.startsWith('store/screenshots/')).map((name) => ({ name, bytes: png }))
    expect(appListingProblems({ manifest, about, screenshots, whatsNew: files.includes('store/whats-new.md') ? 'First' : null, icon: files.includes('icon.png') ? png : null })).toEqual([])
  },
}

describe('the examples in the App guide', () => {
  beforeAll(async () => {
    // jsdom has no constructable stylesheets and no `part`; what an element draws needs neither here.
    class Sheet { replaceSync(): void { /* no layout in jsdom */ } }
    vi.stubGlobal('CSSStyleSheet', Sheet)
    Object.defineProperty(Element.prototype, 'part', { configurable: true, get: () => ({ add: () => undefined }) })
    // gugu.js's own tag says the App's API version, as the host writes it into the page.
    document.head.innerHTML = appRuntimeScriptTag(EXTENSION_API_VERSION)
    vi.stubGlobal('gugu', { onContextChanged: (handler: typeof pushContext) => { pushContext = handler } })
    await import('../../../../apps/desktop/src/session/app-runtime/ui/ui-entry')
  })
  afterAll(() => { Reflect.deleteProperty(Element.prototype, 'part') })
  beforeEach(() => reportError.mockClear())
  afterEach(() => {
    expect(reportError.mock.calls, 'an example reports no error and no hint').toEqual([])
    document.body.innerHTML = ''
    vi.unstubAllEnvs()
    for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true })
  })

  it.each([...examples.keys()])('%s: runs', async (topic) => {
    expect(runs[topic], `${topic} has no run here: write one, as the others`).toBeDefined()
    await runs[topic]!()
  })

  it.each([...examples].flatMap(([topic, files]) => files['manifest.json'] ? [{ topic, manifest: files['manifest.json'] }] : []))('$topic: gugu takes its manifest.json', ({ manifest }) => {
    const part = JSON.parse(manifest) as { contributes?: object }
    const parsed = safeParseExtensionManifest({
      id: 'guide', name: 'Guide', version: '1.0.0', defaultLocale: 'en', apiVersion: EXTENSION_API_VERSION, ...part,
      contributes: { ...('entry' in part || part.contributes ? {} : { tabs: [{ name: 'main', title: 'Main', entry: 'main.html' }] }), ...part.contributes },
    })
    expect(parsed).toEqual({ ok: true, manifest: expect.anything() })
  })

  it.each([...examples].flatMap(([topic, files]) => APP_TOOL_DEFS.flatMap(({ name, schema }) => files[name] ? [{ topic, name, schema, args: files[name] }] : [])))('$topic: $name takes its call', ({ schema, args }) => {
    expect(schema.safeParse(JSON.parse(args)).error).toBeUndefined()
  })

  it('every element is used in one', () => {
    const all = [...examples.values()].flatMap((files) => Object.values(files)).join('\n')
    expect(Object.keys(HOST_ELEMENTS).filter((name) => !all.includes(`<${name}`) && !all.includes(`'${name}'`))).toEqual([])
  })
})
