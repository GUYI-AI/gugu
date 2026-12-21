import { act } from 'react'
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

it('paints new messages before starting star readers, including when switching back', async () => {
  ui = createReactHarness()
  const show = async (chat: string, ready: boolean) => {
    const messages = (ready ? [1, 2] : [1]).map(seq => message({ id: chat + seq, chat_id: chat, seq, content: chat + ' row ' + seq }))
    const rows = messages.map(item => ({ type: 'message' as const, message: item }))
    const rowProps = readOnlyRowProps({ rows, messages, isRoomChat: true, memberProfiles: {}, topicAnchors: undefined })
    await renderWithAppProviders(ui, <div style={{ height: 380, width: 500, display: 'flex', flexDirection: 'column' }}>
      <MessageList rows={rows} rowProps={rowProps} resetKey={chat} windowReady={ready} />
    </div>)
  }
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
