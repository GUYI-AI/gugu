import { act, useRef, useState } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import { MessageBody } from '@/components/chat/MessageBody'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { i18n } from '@/i18n'
import { useSourceMessageReveal } from '@/hooks/useSourceMessageReveal'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

const chatId = 'synthetic-annotation-room'
const comment = (number: number, excerpt?: string, target = 'Chen') => ({
  number, target, comment: `Comment number ${number}`, promptText: 'MODEL_ONLY_SENTINEL',
  ...(excerpt ? { source: { kind: 'chat', chatId, messageId: `source-${number}`, excerpt } } : {}),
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

it('shows only the target and comment for old records, and never makes them clickable', async () => {
  const message = decoded('old', [comment(1, undefined, 'plans/index.html')])
  await act(async () => harness.render(<MessageBody message={message} compact isGroup senderName="Fixture Author" time={null} onShowAnnotationSource={vi.fn()} />))
  expect(harness.container.textContent).not.toContain('1 · index.html')
  await expect.element(page.getByText('Comment number 1')).toBeVisible()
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
