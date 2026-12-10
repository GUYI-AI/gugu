// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { appRuntimeScriptTag } from '../../../../apps/desktop/src/session/shared/extensions/app-runtime-protocol'
import { EXTENSION_API_VERSION } from '../../../../apps/desktop/src/session/shared/extensions/bridge-protocol'
import { HOST_ELEMENTS } from '../../../../apps/desktop/src/session/app-runtime/ui/ui-elements'
import { GUIDE_TOPIC_BYTE_BUDGET } from '../../../../apps/desktop/electron/mcp/gugu-guide-tool'
import { exampleOf, pageFiles, PAGES_DIR, readPage, tablesIn, topicOfPage, withTables } from './appGuideTables'

// The App guide pages against the code they teach: their interface tables are what the code says, what the code offers is on
// a page, and their examples run. A new element, attribute, token or class with no words for it turns this red.

const pages = pageFiles().map((file) => ({ file, topic: topicOfPage(file), text: readPage(file) }))
const page = (topic: string) => pages.find((entry) => entry.topic === topic)!.text
const exampleText = pages.map(({ text }) => Object.values(exampleOf(text)).join('\n')).join('\n')

/** The look's own classes and roles, as ui.css selects them. */
function lookMarkup(): string[] {
  const css = readFileSync(join(__dirname, '../../../../apps/desktop/src/session/app-runtime/ui/ui.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@font-face \{[^}]*\}/g, '')
  const selectors = [...css.matchAll(/([^{};]+)\{/g)].map(([, selector]) => selector!).filter((selector) => !selector.trim().startsWith('@')).join('\n')
  return [...new Set([...selectors.matchAll(/\.[a-z][a-z-]*/g), ...selectors.matchAll(/role='[a-z]+'/g)].map(([found]) => found.replaceAll("'", '"')))].sort()
}

describe('App guide pages', () => {
  it.each(pages)('$topic: its tables are what the code says (`vitest -u` rewrites them)', async ({ file, text }) => {
    await expect(withTables(text)).toMatchFileSnapshot(join(PAGES_DIR, file))
  })

  it.each(pages)('$topic: fits one tool answer', ({ text }) => {
    expect(text).toMatch(/^# \S/)
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(GUIDE_TOPIC_BYTE_BUDGET)
  })

  it('each table is on one page', () => {
    const tables = pages.flatMap(({ text }) => tablesIn(text))
    expect(tables).toEqual(expect.arrayContaining(['elements', 'tokens']))
    expect(new Set(tables).size).toBe(tables.length)
  })

  it('every element is used in an example that runs', () => {
    expect(Object.keys(HOST_ELEMENTS).filter((name) => !exampleText.includes(`<${name}`) && !exampleText.includes(`'${name}'`))).toEqual([])
  })

  it('every class and role the look styles is on apps/ui', () => {
    const markup = lookMarkup()
    expect(markup).toEqual(expect.arrayContaining(['.card', '.primary', 'role="tab"']))
    expect(markup.filter((name) => !page('apps/ui').includes(name))).toEqual([])
  })

  it('turns red for an element with no words on its page', () => {
    const more = { ...HOST_ELEMENTS, 'gugu-badge': { says: 'a count', attributes: {} } }
    expect(withTables(page('apps/ui/components'), more)).not.toBe(page('apps/ui/components'))
  })
})

let pushContext: (context: object) => void
/** Runs a page's example as an App page runs: its HTML, then its script, over this `gugu`. */
async function run(topic: string, gugu: Record<string, unknown>) {
  const { 'main.html': html, 'app.js': script } = exampleOf(page(topic))
  expect(html, 'the sandbox runs no inline script').not.toMatch(/<script(?![^>]*\bsrc=)|\son\w+=/)
  vi.stubGlobal('gugu', gugu)
  // ui.js read the context when it loaded; this page's comes as the host pushes a new one.
  pushContext(await (gugu.getContext as undefined | (() => Promise<object>))?.() ?? {})
  document.body.innerHTML = html!
  const AsyncFunction = (async () => undefined).constructor as new (code: string) => () => Promise<void>
  await new AsyncFunction(script!)()
}

describe('the examples on the pages run', () => {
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
  const reportError = vi.fn(async (_message: string) => undefined)
  beforeEach(() => reportError.mockClear())
  afterEach(() => {
    expect(reportError.mock.calls, 'an example reports no error and no hint').toEqual([])
    document.body.innerHTML = ''
  })
  const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!

  it('apps/ui: a name typed is a row', async () => {
    await run('apps/ui', { reportError })
    expect($('#count').textContent).toBe('0 coming')
    $('input').setAttribute('value', '<b>tea</b>')
    $('form').dispatchEvent(new Event('submit', { cancelable: true }))
    expect([...document.querySelectorAll('#people li strong')].map((row) => row.textContent)).toEqual(['<b>tea</b>'])
    expect($('#count').textContent).toBe('1 coming')
  })

  it('apps/ui/components: lists the picked computer\'s files, and says when there are none', async () => {
    const files = [{ name: 'report.pdf', by: 'user:lin', at: new Date(Date.now() - 180_000).toISOString() }]
    const callProgram = vi.fn(async () => ({ structuredContent: { files } }))
    const context = { locale: 'en', chat: { id: 'chat-1' }, device: { id: 'device:mini', name: 'Mini', online: true } }
    await run('apps/ui/components', {
      reportError, callProgram, chooseDevice: async () => undefined, getContext: async () => context,
      chats: { members: async () => ({ members: [{ id: 'user:lin', name: 'Lin', kind: 'human' }] }) },
    })
    await vi.waitFor(() => expect($('#files gugu-avatar').shadowRoot!.textContent).toContain('Lin'))
    expect(callProgram).toHaveBeenCalledWith('list_exports', {}, { device: 'device:mini' })
    expect($('#files gugu-file-mark').dataset.fileIcon).toBe('pdf')
    expect($('#files gugu-time').shadowRoot!.textContent).toBe('3 min ago')
    expect($('#none').hidden).toBe(true)
    files.length = 0
    $('#refresh').click()
    await vi.waitFor(() => expect($('#none').hidden).toBe(false))
    expect($('#none').shadowRoot!.querySelector('svg')).not.toBeNull()
  })
})
