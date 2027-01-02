// @vitest-environment jsdom
import { act } from 'react'
import { expect, it } from 'vitest'
import { useMessageQuote } from '../../../../apps/desktop/src/hooks/useMessageQuote'
import { useChatStore } from '../../../../apps/desktop/src/store/chatContext'
import { createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'

it('scopes selected words by chat, drops retracted excerpts and keeps a whisper out of public quotes', async () => {
  const harness = createReactHarness()
  const first = message({ id: 'a', sender_user_id: 'ada' })
  const second = message({ id: 'b', sender_user_id: 'bo' })
  const privateRow = message({ id: 'c', sender_user_id: 'ada', is_whisper: true, to_user_ids: ['me'] })
  let active!: ReturnType<typeof useMessageQuote>
  let peer: string | undefined
  function Probe({ chatId, rows }: { chatId: string; rows: typeof first[] }) {
    active = useMessageQuote(chatId, id => id ?? '', rows)
    peer = useChatStore('draftWhispers').draftWhispers[chatId]
    return null
  }
  const render = (rows: typeof first[], chatId = first.chat_id) =>
    renderWithAppProviders(harness, <Probe chatId={chatId} rows={rows} />, { auth: { id: 'me' } })
  const add = (row: typeof first, text: string) => act(async () => {
    active.onQuote({ ...row, content: text }, { originalContent: row.content, anchor: { itemId: row.id, start: 0, raw: text } })
  })
  const texts = () => active.quote?.passages?.map(item => item.text)
  try {
    await render([first, second])
    await add(first, 'one')
    await add(second, 'two')
    await add(first, 'one')
    expect(texts()).toEqual(['one', 'two'])
    await render([], 'another')
    expect(active.quote).toBeNull()
    await render([])
    expect(texts()).toEqual(['one', 'two'])
    await render([{ ...first, retracted_at: first.created_at }, second, privateRow])
    expect(texts()).toEqual(['two'])
    expect(active.quote?.messageId).toBe('b')
    await add(privateRow, 'private')
    expect(peer).toBe('ada')
    expect(texts()).toEqual(['private'])
    await add(second, 'public')
    expect(texts()).toEqual(['public'])
    expect(active.quote?.source?.sender_user_id).toBe('bo')
    await render([{ ...second, unreadable: 'unavailable' }])
    expect(active.quote).toBeNull()
  } finally { harness.cleanup() }
})
