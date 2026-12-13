import { act, useRef, useState } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import { createChatContext, createChatState } from '@gugu/session-chat-ui'
import { AgentConversationView } from '@renderer/lib/chat/agent-conversation-view'
import { MessageBody } from '@/components/chat/MessageBody'
import { MessageBubble } from '@/components/chat/MessageBubble'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { i18n } from '@/i18n'
import { useSourceMessageReveal } from '@/hooks/useSourceMessageReveal'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

const chatId = 'synthetic-annotation-room'
const comment = (number: number, excerpt?: string, target = 'Chen') => ({
  number, target, comment: `Comment number ${number}`, promptText: 'MODEL_ONLY_SENTINEL',
  ...(excerpt ? { source: { kind: 'chat' as const, chatId, messageId: `source-${number}`, excerpt } } : {}),
})
const decoded = (id: string, annotations: unknown, content = '') => messageItemFromRow({
  id, chat_id: chatId, sender_user_id: 'fixture-author', seq: 4, content_type: 'text', content,
  created_at: '2026-12-10T00:00:00Z', annotations,
}, 'fixture-reader')!
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
beforeAll(() => i18n.changeLanguage('en-US'))
afterEach(() => harness.cleanup())

it('paints the exact selected excerpt once per annotation, pairs it with its comment, then draws ordinary body', async () => {
  const open = vi.fn()
  const message = decoded('compound', [comment(1, 'First exact sentence'), comment(7, 'Second exact sentence'), comment(2, 'Third exact sentence')], 'The final **body**')
  await act(async () => harness.render(<MessageBody message={message} compact={false} isGroup senderName="Fixture Author" time={null} onShowAnnotationSource={open} />))
  expect(harness.container.textContent).toContain('First exact sentence')
  const rows = Array.from(harness.container.querySelectorAll('[data-message-annotation]'))
  expect(rows.map(row => row.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
    'First exact sentenceComment number 1', 'Second exact sentenceComment number 7', 'Third exact sentenceComment number 2',
  ])
  const body = page.getByText('The final body')
  await expect.element(body).toBeVisible()
  expect(rows[2]!.compareDocumentPosition(body.element()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  await page.getByRole('button', { name: 'Go to the quoted message' }).nth(1).click()
  expect(open).toHaveBeenCalledExactlyOnceWith('source-7')
  expect(harness.container.textContent).not.toMatch(/MODEL_ONLY|7 · Chen/)
})

it('omits untyped names without stored evidence, but keeps the old file line locator', async () => {
  const message = decoded('old', [comment(1), comment(2, undefined, 'plan.md'), comment(3, undefined, 'plan.md (第 3 行)')])
  await act(async () => harness.render(<MessageBody message={message} compact isGroup senderName="Fixture Author" time={null} onShowAnnotationSource={vi.fn()} />))
  const rows = [...harness.container.querySelectorAll('[data-message-annotation]')]
  expect(rows.map(row => row.textContent)).toEqual([
    'Comment number 1', 'Comment number 2', 'plan.md (第 3 行)Comment number 3',
  ])
  expect(harness.container.querySelector('[role=button], button')).toBeNull()
  expect(harness.container.textContent).not.toContain('MODEL_ONLY_SENTINEL')
})

it('renders file excerpts under their name, and clamps an ordinary historical quote to two lines instead of 160px', async () => {
  const file = { ...comment(1, undefined, 'docs/Spec.md'), source: { kind: 'file', excerpt: 'Only the exact file selection' } }
  const quote = 'This long source sample should display on two lines in the reply and never arbitrarily cap the width. '.repeat(5)
  const sourceMessage = decoded('file', [file])
  const oldReply = decoded('reply', null, `> [Lee]: ${quote}\n\nOrdinary reply text`)
  await act(async () => harness.render(<div style={{ width: 325 }}><MessageBody message={sourceMessage} compact={false} isGroup senderName="Fixture Author" time={null} />
    <MessageBody message={oldReply} compact={false} isGroup senderName="Lee" time={null} /></div>))
  expect(harness.container.textContent).toContain('Spec.md')
  expect(harness.container.textContent).toContain('Only the exact file selection')
  const preview = harness.container.querySelectorAll<HTMLElement>('[data-citation-excerpt]')[1]!
  expect(preview.clientWidth).toBeGreaterThan(160)
  expect(getComputedStyle(preview).webkitLineClamp).toBe('2')
})


it('keeps literal evidence when the existing source jump cannot load its target', async () => {
  const show = vi.fn(async () => { throw new Error('Missing source fixture') })
  const message = decoded('removed', [comment(1, 'This <b>selection</b> is literal')])
  function View() {
    const [notice, setNotice] = useState('')
    const reveal = useSourceMessageReveal({ activeChatId: chatId, viewportKey: "primary", revealMessage: show, setFlashMessageId: () => {},
      flashTimerRef: useRef(null), onMissing: () => {
        setNotice(i18n.t('chatArea.source.notVisible', { ns: 'messaging' }))
      } })
    return <><MessageBody message={message} compact isGroup senderName="Fixture Author" time={null}
      onShowAnnotationSource={reveal} /><p role="status">{notice}</p></>
  }
  await harness.render(<View />)
  expect(harness.container.querySelectorAll('[data-citation-excerpt] b')).toHaveLength(0)
  expect(harness.container.querySelectorAll("button[data-citation-frame]")).toHaveLength(1)
  const quote = page.getByRole('button', { name: 'Go to the quoted message' })
  await quote.click()
  await expect.element(page.getByRole('status')).toHaveTextContent('The source message is not in this view.')
  expect(show).toHaveBeenCalledExactlyOnceWith('source-1')
  expect(quote.element().textContent).toBe('This <b>selection</b> is literal')
})

it.each([false, true])('keeps the timestamp off the last annotation text (phone=%s)', async compactMobile => {
  await page.viewport(compactMobile ? 390 : 1100, 800)
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.width = compactMobile ? '370px' : '900px'
  const bubble = (id: string, annotations: unknown, text = '') => <MessageBubble msg={decoded(id, annotations, text)}
    compactMobile={compactMobile} onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />
  await renderWithAppProviders(harness, <>
    {bubble('single-comment', [comment(1, 'Quoted first sentence')])}
    {bubble('three-comments', [comment(1, 'Quoted first sentence'), comment(2, 'Quoted second sentence'), comment(3, 'Quoted third sentence')])}
    {bubble('old-comment', [comment(1)])}
    {bubble('quote-only', [{ ...comment(1, 'Quoted without a comment'), comment: '' }])}
    {bubble('with-body', [comment(1, 'Quoted first sentence')], 'A normal final body')}
  </>)
  const bubbles = [...harness.container.querySelectorAll('[data-message-bubble]')]
  expect(bubbles).toHaveLength(5)
  expect(bubbles[2]!.querySelector('[data-citation-frame]')).toBeNull()
  for (const [index, root] of bubbles.entries()) {
    const time = root.querySelector('[data-message-time]')!
    expect(time.hasAttribute('data-inline')).toBe(true)
    const timeRect = time.getBoundingClientRect()
    const lastPair = [...root.querySelectorAll('[data-message-annotation]')].at(-1)!
    const lastText = lastPair.lastElementChild!
    const range = document.createRange()
    range.selectNodeContents(lastText)
    const textRects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0)
    expect(textRects.length).toBeGreaterThan(0)
    for (const rect of textRects) {
      const overlapX = Math.min(rect.right, timeRect.right) - Math.max(rect.left, timeRect.left)
      const overlapY = Math.min(rect.bottom, timeRect.bottom) - Math.max(rect.top, timeRect.top)
      expect(Math.min(overlapX, overlapY), `bubble ${index + 1}`).toBeLessThanOrEqual(0.5)
    }
  }
})

it.each([1100, 390])('keeps 4px within a quote pair and 12px between comment groups (%d px)', async width => {
  await page.viewport(width, 800)
  harness.container.style.width = `${width - 24}px`
  const message = decoded('spacing', [comment(1, 'Quoted first sentence'), comment(2, 'Quoted second sentence'), comment(3, 'Quoted third sentence')])
  await act(async () => harness.render(<MessageBody message={message} compact={width === 390} isGroup senderName="Fixture Author" time={null} />))
  const pairs = [...harness.container.querySelectorAll<HTMLElement>('[data-message-annotation]')]
  expect(pairs).toHaveLength(3)
  pairs.forEach((pair, index) => {
    const [quote, words] = pair.children
    expect(words!.getBoundingClientRect().top - quote!.getBoundingClientRect().bottom).toBeCloseTo(4, 1)
    if (index) expect(pair.getBoundingClientRect().top - pairs[index - 1]!.getBoundingClientRect().bottom).toBeCloseTo(12, 1)
  })
})

function pixel(background: string, foreground?: string) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d')!
  for (const color of foreground ? [background, foreground] : [background]) {
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 1, 1)
  }
  return [...ctx.getImageData(0, 0, 1, 1).data]
}

function luminance(sample: number[]) {
  return sample.slice(0, 3).reduce((sum, channel, index) => {
    const x = channel / 255
    return sum + [0.2126, 0.7152, 0.0722][index]! * (x < 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
  }, 0)
}

it.each(['light', 'dark'])('makes the native own-message quote rule visible without retinting the group rule (%s)', async theme => {
  await page.viewport(1200, 900)
  const previous = document.documentElement.dataset.theme
  document.documentElement.dataset.theme = theme
  harness.container.className = `gugu-skin em${theme}`
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', agentConversation: true, userGutter: 0 } })
  const state = createChatState(context)
  const notes = [comment(1, 'Exact quoted words'), comment(2, 'Second quote')]
  state.transcript.history.seed([{ id: 'native-turn', seq: 1, initiator: 'user', outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'native-message', seq: 0, role: 'user', text: 'An ordinary body', annotations: notes },
  ] }])
  try {
    await renderWithAppProviders(harness, <>
      <div data-testid="native-task" style={{ width: 670, height: 380, display: 'flex' }}>
        <AgentConversationView context={context} state={state} />
      </div>
      <MessageBubble msg={{ ...decoded('mine-in-group', notes), is_mine: true }} isGroup
        onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />
    </>)
    const task = page.getByTestId('native-task')
    const read = (root: Element, selector: string) => root.querySelector<HTMLElement>(selector)
    const native = () => read(task.element(), '[data-agent-conversation-message][data-side="right"] [data-user-card] [data-citation-frame]')
    await expect.poll(() => native()?.textContent).toBe('Exact quoted words')
    const quote = native()!
    const pairs = [...task.element().querySelectorAll('[data-message-annotation]')]
    expect(pairs).toHaveLength(2)
    expect(pairs[0]!.lastElementChild!.getBoundingClientRect().top - quote.getBoundingClientRect().bottom).toBeCloseTo(4, 1)
    expect(pairs[1]!.getBoundingClientRect().top - pairs[0]!.getBoundingClientRect().bottom).toBeCloseTo(12, 1)
    const back = getComputedStyle(quote.closest('[data-user-card]')!).backgroundColor
    const border = getComputedStyle(quote).borderLeftColor
    const bg = pixel(back)
    expect(bg[3]).toBe(255)
    const a = luminance(pixel(back, border)), b = luminance(bg)
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThan(1.8)

    const group = read(harness.container, '[data-message-bubble] [data-citation-frame]')!
    expect(group.dataset.mine).toBe('true')
    const token = group.cloneNode(false) as HTMLElement
    token.style.borderLeftColor = 'var(--bubble-quote-bar-mine, currentColor)'
    group.after(token)
    try {
      expect(pixel(getComputedStyle(group).borderLeftColor)).toEqual(pixel(getComputedStyle(token).borderLeftColor))
    } finally { token.remove() }
  } finally {
    await harness.render(null)
    state.dispose()
    context.dispose()
    if (previous) document.documentElement.dataset.theme = previous
    else delete document.documentElement.dataset.theme
  }
})
