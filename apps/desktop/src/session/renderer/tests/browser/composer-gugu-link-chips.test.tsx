import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatComposer, PromptLinkResolverContext, type ContextMentionProvider, type PromptEditorRef, type DraftLinkName, type PromptLinkResolver } from '@gugu/session-ui/react/components'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { MentionPill } from '@/components/markdown/MentionPill'
import { LinkPillMark } from '@gugu/session-ui/react/components'
import '@/styles/tokens.css'
import '@renderer/index.css'

const id = '11111111-2222-4333-8444-555555555555'
const file = 'gugu-file://' + id + '?stamp=2026-12-10T01%3A22%3A30Z#range=销售!B2:D4'
const group = 'gugu-chat://' + id
const message = 'gugu-beta://chat/' + id + '/message/22222222-1111-4333-8444-555555555555'
const topic = 'gugu-chat://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const person = 'gugu-chat://bbbbbbbb-aaaa-4ccc-8ddd-eeeeeeeeeeee'
const agent = 'gugu-chat://cccccccc-bbbb-4aaa-8ddd-eeeeeeeeeeee'
const session = 'gugu://session/task-139'
const unavailable = 'gugu-file://a1111111-2222-4333-8444-555555555555'
const thrown = 'gugu-file://b1111111-2222-4333-8444-555555555555'

let root: Root | null = null
let host: HTMLDivElement | null = null

afterEach(() => {
  root?.unmount()
  host?.remove()
  root = null
  host = null
  vi.restoreAllMocks()
})

async function mount(resolve: PromptLinkResolver, mentionProvider?: ContextMentionProvider, chatHost = false) {
  const api: { current: PromptEditorRef | null } = { current: null }
  const submitted: string[] = []
  host = document.createElement('div')
  host.className = 'gugu-skin'
  host.style.width = 'min(680px, 100vw)'
  // A chat's composer (ChatMessageComposer) sits in this host; an agent session's composer does not.
  if (chatHost) host.setAttribute('data-chat-composer-host', '')
  document.body.append(host)
  root = createRoot(host)
  root.render(
    <SessionLocalizationProvider>
      <PromptLinkResolverContext.Provider value={resolve}>
        <ChatComposer editorApiRef={api} mentionProvider={mentionProvider} editorOptions={{ messageChat: id }} onSubmit={(text) => { submitted.push(text) }} />
      </PromptLinkResolverContext.Provider>
    </SessionLocalizationProvider>,
  )
  await until('real composer mounted', () => api.current !== null && host?.querySelector('[contenteditable=true]') != null)
  const editable = host.querySelector<HTMLElement>('[contenteditable=true]')!
  return { editor: api.current!, editable, submitted }
}

function paste(input: HTMLElement, text: string) {
  const data = new DataTransfer()
  data.setData('text/plain', text)
  input.focus()
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
}

const mod = () => /Mac/.test(navigator.platform) ? 'Meta' : 'Control'
const chord = (key: string) => '{' + mod() + '>}' + key + '{/' + mod() + '}'

async function clipboardText(input: HTMLElement): Promise<string> {
  await userEvent.keyboard(chord('a'))
  const data = new DataTransfer()
  input.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }))
  return data.getData('text/plain')
}

const names: Record<string, string> = { [file]: '验收报告.md', [group]: '研发群', [message]: '听澜：修好了', [session]: '验证手机版', [topic]: '北极熊', [person]: '白石', [agent]: '小明' }
const marks: Record<string, DraftLinkName['mark']> = { [file]: 'file', [group]: 'group', [message]: 'message', [session]: 'session', [topic]: 'topic', [person]: 'person', [agent]: 'agent' }
const resolved: PromptLinkResolver = async (ref) => names[ref.href] ? { name: names[ref.href]!, mark: marks[ref.href]! } : null
const pills = (input: HTMLElement) => [...input.querySelectorAll('[data-mention-kind=link], [data-mention-kind=file]')]

describe('Gugu links in the real composer editor', () => {
  it.each([390, 900])('paste draws the existing file atom, but copy and submit use the exact URL at %i px', async (width) => {
    await page.viewport(width, 680)
    const { editor, editable, submitted } = await mount(resolved)
    paste(editable, '先看 ' + file + '。')
    await until('existing mention atom renders', () => pills(editable).length === 1)
    const pill = pills(editable)[0]!
    expect(pill.textContent).toBe(names[file])
    expect(pill.getAttribute('data-link-mark')).toBe('file')
    expect(getComputedStyle(pill)).toMatchObject({ borderRadius: '4px', paddingLeft: '4px', paddingRight: '4px' })
    expect(getComputedStyle(pill).boxShadow).not.toBe('none')
    expect(editable.querySelector('a')).toBeNull()
    expect(editor.getText()).toBe('先看 ' + file + '。')
    expect(await clipboardText(editable)).toBe('先看 ' + file + '。')
    await userEvent.keyboard('{Enter}')
    await until('original text was sent', () => submitted.length === 1)
    expect(submitted).toEqual(['先看 ' + file + '。'])
  })

  it('draws a pasted link in a chat composer as the sent bubble draws it, tinted with no ring', async () => {
    const { editable } = await mount(resolved, undefined, true)
    paste(editable, '先看 ' + file + '。')
    await until('existing mention atom renders', () => pills(editable).length === 1)
    const style = getComputedStyle(pills(editable)[0]!)
    expect(style).toMatchObject({ borderRadius: '3px', paddingLeft: '3px', paddingRight: '3px', boxShadow: 'none' })
    expect(style.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
  })

  it('restores all four subjects and ordinary URL and email remain plain, including explicit Markdown around a Gugu link', async () => {
    const { editor, editable } = await mount(resolved)
    const original = file + '\n[原标签](' + group + ') ' + message + '\n' + session + ' https://example.com/page me@example.com'
    editor.setText(original)
    await until('all four atom names restored', () => pills(editable).length === 4)
    expect(pills(editable).map(pill => pill.textContent)).toEqual([names[file], names[group], names[message], names[session]])
    expect(pills(editable).map(pill => pill.getAttribute('data-link-mark'))).toEqual(['file', 'group', 'message', 'session'])
    expect(editable.textContent).toContain('https://example.com/page me@example.com')
    expect(editable.querySelector('a')).toBeNull()
    expect(editor.getText()).toBe(original)
    editor.setText(original)
    expect(pills(editable)).toHaveLength(4)
  })

  it('uses the same surface and glyphs as a sent link for the chat variants', async () => {
    const { editable } = await mount(resolved)
    paste(editable, [topic, person, agent].join(' '))
    await until('typed chat marks', () => pills(editable).length === 3)
    expect(pills(editable).map(pill => pill.getAttribute('data-link-mark'))).toEqual(['topic', 'person', 'agent'])
    const sent = document.createElement('div')
    sent.className = 'gg-md'
    host!.append(sent)
    const sentRoot = createRoot(sent)
    try {
      sentRoot.render(<MentionPill href={topic} onClick={() => {}} icon={<LinkPillMark kind="topic" />}>{names[topic]}</MentionPill>)
      await until('sent surface drawn', () => !!sent.querySelector('.gg-md-mention svg'))
      const draft = pills(editable)[0]!
      const bubble = sent.querySelector('.gg-md-mention')!
      const styles = (pill: Element) => {
        const { backgroundColor, borderRadius, boxShadow, paddingLeft, paddingRight, textDecorationLine } = getComputedStyle(pill)
        return { backgroundColor, borderRadius, boxShadow, paddingLeft, paddingRight, textDecorationLine }
      }
      expect(styles(draft)).toEqual(styles(bubble))
      expect(draft.querySelector('.gg-md-mention-icon svg')?.innerHTML).toBe(bubble.querySelector('svg')?.innerHTML)
    } finally {
      sentRoot.unmount()
      sent.remove()
    }
  })

  it('keeps the caret inside the phone composer after six pastes and their async completions', async () => {
    await page.viewport(375, 680)
    const lookup = Promise.withResolvers<DraftLinkName>()
    const { editor, editable } = await mount(() => lookup.promise)
    host!.style.setProperty('--text-scale', '1.25')
    // Keep an existing draft in the editor so neither the raw nor the resolved rows fit the viewport.
    editor.setText('Draft line 1\nDraft line 2\nDraft line 3\n')
    const view = (editable as HTMLElement & { editor: { view: { state: { selection: { head: number } }; coordsAtPos: (pos: number) => { top: number; bottom: number } } } }).editor.view
    let scroll = editable.parentElement!
    while (getComputedStyle(scroll).overflowY !== 'auto') scroll = scroll.parentElement!
    const caretVisible = () => {
      const caret = view.coordsAtPos(view.state.selection.head)
      const bounds = scroll.getBoundingClientRect()
      return caret.top >= bounds.top + scroll.clientTop - 1
        && caret.bottom <= bounds.top + scroll.clientTop + scroll.clientHeight + 1
    }
    for (let i = 0; i < 6; i++) paste(editable, file + '\n')
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight)
    expect(caretVisible()).toBe(true)
    lookup.resolve({ name: 'Long file name '.repeat(45), mark: 'file' })
    await until('all six links complete', () => pills(editable).length === 6)
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight)
    expect(caretVisible()).toBe(true)
  })

  it('reserves the same trailing space for long links and @ names', async () => {
    await page.viewport(390, 680)
    const { editor, editable } = await mount(async () => ({ name: 'Long-file-name-'.repeat(60), mark: 'file' }))
    const checkLabel = (label: HTMLElement) => {
      const wrapper = label.closest<HTMLElement>('.mention-pill-wrapper')!
      const reserved = 0.3 * parseFloat(getComputedStyle(wrapper).fontSize)
      expect(wrapper.getBoundingClientRect().right).toBeLessThanOrEqual(editable.getBoundingClientRect().right - reserved + 1)
      expect(label.scrollWidth).toBeGreaterThan(label.clientWidth)
      expect(getComputedStyle(label).textOverflow).toBe('ellipsis')
    }
    paste(editable, file)
    await until('long link chip', () => pills(editable).length === 1)
    checkLabel(pills(editable)[0]!.querySelector<HTMLElement>('.gg-md-mention-label')!)
    editor.setText('')
    const name = 'Long agent name '.repeat(60)
    editor.insertMention({ id: 'long-agent', kind: 'custom', role: 'agent', name, label: name })
    const plainLabel = () => editable.querySelector<HTMLElement>('[data-mention-id="long-agent"] > span')
    await until('long plain mention', () => !!plainLabel())
    checkLabel(plainLabel()!)
  })

  it('does not freeze ordinary mention metadata when a draft also has a named link', async () => {
    let pending = true
    const provider: ContextMentionProvider = {
      search: async () => [],
      resolve: (target, name) => ({ id: target, label: target, kind: 'file', name, pending }),
    }
    const { editor, editable } = await mount(resolved, provider)
    const original = '@[local.md](/workspace/local.md) ' + file
    editor.setText(original)
    await until('both mentions draw, one pending', () => pills(editable).length === 2 && pills(editable)[0]!.hasAttribute('data-mention-pending'))
    pending = false
    editor.setText(original)
    await until('ordinary mention reflects the latest metadata', () => pills(editable).length === 2 && !pills(editable)[0]!.hasAttribute('data-mention-pending'))
    expect(editor.getText()).toBe(original)
  })

  it('shows a denied file as a neutral chip without sending or copying the replacement label', async () => {
    const title = 'Unavailable: removed, or you cannot see it'
    const resolve = vi.fn<PromptLinkResolver>(async (ref) => ref.href === unavailable
      ? { name: 'File unavailable', mark: null, title } : null)
    const { editor, editable } = await mount(resolve)
    const original = unavailable + ' ' + thrown
    paste(editable, original)
    await until('both references were asked; only the settled one is drawn', () => resolve.mock.calls.length === 2 && pills(editable).length === 1)
    expect(editable.textContent).toBe('File unavailable ' + thrown)
    expect(pills(editable)[0]).toMatchObject({ title })
    expect(pills(editable)[0]!.getAttribute('data-unavailable')).toBe('true')
    expect(editor.getText()).toBe(original)
    expect(await clipboardText(editable)).toBe(original)
  })

  it('does not replace a URL after the user manually changes its text while the request is pending', async () => {
    const name = Promise.withResolvers<DraftLinkName>()
    const resolve = vi.fn<PromptLinkResolver>(() => name.promise)
    const { editor, editable } = await mount(resolve)
    paste(editable, file)
    await until('reader is in flight', () => resolve.mock.calls.length === 1)
    await userEvent.keyboard('{Backspace}')
    name.resolve({ name: names[file]!, mark: 'file' })
    await new Promise<void>(done => requestAnimationFrame(() => done()))
    expect(editor.getText()).toBe(file.slice(0, -1))
    expect(pills(editable)).toHaveLength(0)
  })

  it('keeps a URL that the author extends while the old name is still in flight', async () => {
    const name = Promise.withResolvers<DraftLinkName>()
    const resolve = vi.fn<PromptLinkResolver>(() => name.promise)
    const { editor, editable } = await mount(resolve)
    paste(editable, file)
    await until('reader is in flight', () => resolve.mock.calls.length === 1)
    await userEvent.keyboard('5')
    name.resolve({ name: names[file]!, mark: 'file' })
    await new Promise<void>(done => requestAnimationFrame(() => done()))
    expect(editor.getText()).toBe(file + '5')
    expect(pills(editable)).toHaveLength(0)
  })

  it('press puts the caret after the atom without opening it; Backspace removes it and undo restores it', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { editor, editable } = await mount(resolved)
    paste(editable, file)
    await until('atom available', () => pills(editable).length === 1)
    await userEvent.click(pills(editable)[0]!, { position: { x: 32, y: 8 } })
    await userEvent.keyboard('!')
    expect(editor.getText()).toBe(file + '!')
    expect(open).not.toHaveBeenCalled()
    editor.setText('前 ' + file)
    await until('new draft atom', () => pills(editable).length === 1 && editor.getText() === '前 ' + file)
    editor.focus('end')
    // Backspace is an independent user gesture rather than part of the editor's 500 ms history group.
    await new Promise<void>(done => setTimeout(done, 550))
    await userEvent.keyboard('{Backspace}')
    expect(editor.getText()).toBe('前 ')
    await userEvent.keyboard(chord('z'))
    expect(editor.getText()).toBe('前 ' + file)
    expect(pills(editable)).toHaveLength(1)
  })

  it('an undo removes the pasted URL, rather than undoing the name decoration first', async () => {
    const { editor, editable } = await mount(resolved)
    paste(editable, file)
    await until('named paste available', () => pills(editable).length === 1)
    await userEvent.keyboard(chord('z'))
    expect(editor.getText()).toBe('')
  })
})
