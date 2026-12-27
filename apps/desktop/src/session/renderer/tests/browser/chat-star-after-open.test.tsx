import { act, useLayoutEffect } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { MessageList } from '@/components/chat/MessageList'
import { readOnlyRowProps } from '@/components/chat/readOnlyRowProps'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'

const reads = vi.hoisted(() => vi.fn((row: { id: string }) => row.id.endsWith('2')))
vi.mock('@/lib/messages/messageStar', async original => ({
  ...await original<object>(), useMessageStarred: reads,
}))

let ui: ReturnType<typeof createReactHarness>
afterEach(() => { ui.cleanup(); reads.mockClear() })

const frame = () => act(async () => {
  await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve)))
})

function AtCommit({ observe }: { observe: () => void }) {
  useLayoutEffect(() => { observe() }, [observe])
  return null
}

it('paints new messages before starting star readers, including when switching back', async () => {
  ui = createReactHarness()
  const show = async (chat: string, ready: boolean, pendingAnchor = false) => {
    const atCommit: number[] = []
    const messages = (ready ? [1, 2] : [1]).map(seq => message({ id: chat + seq, chat_id: chat, seq, content: chat + ' row ' + seq }))
    const rows = messages.map(item => ({ type: 'message' as const, message: item }))
    const rowProps = readOnlyRowProps({ rows, messages, isRoomChat: true, memberProfiles: {}, topicAnchors: undefined })
    await renderWithAppProviders(ui, <div style={{ height: 380, width: 500, display: 'flex', flexDirection: 'column' }}>
      <MessageList rows={rows} rowProps={rowProps} resetKey={chat} windowReady={ready}
        initialTopMostItemIndex={pendingAnchor ? null : { index: 'LAST', align: 'end' }} />
      <AtCommit observe={() => atCommit.push(reads.mock.calls.length)} />
    </div>)
    expect(atCommit[0]).toBe(0)
  }
  await show('restoring', true, true)
  await frame()
  await frame()
  expect(reads).not.toHaveBeenCalled()
  await show('restoring', true)
  await until('star appears after the saved landing', () => !!ui.container.querySelector('[data-testid="message-star"]'))
  for (const chat of ['room', 'topic', 'room']) {
    reads.mockClear()
    await show(chat, false)
    await frame()
    expect(ui.container.textContent).toContain(chat + ' row 1')
    expect(reads).not.toHaveBeenCalled()
    await show(chat, true)
    expect(ui.container.textContent).toContain(chat + ' row 2')
    await until('star visible after the new row', () => !!ui.container.querySelector('[data-testid="message-star"]'))
    expect(reads.mock.calls.every(([row]) => row.id.startsWith(chat))).toBe(true)
    expect(ui.container.querySelectorAll('[data-testid="message-star"]')).toHaveLength(1)
  }
})
