// @vitest-environment jsdom
// China edition: a block is offered only where the server enforces it, and lifting one is always offered. A topic
// named from a hidden message does not write that name under it.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ blocked: false, reading: { state: 'unknown' } as { state: string; value?: unknown } }))
vi.mock('../../../apps/desktop/src/lib/safety', () => ({
  block: vi.fn(), unblock: vi.fn(), openReport: vi.fn(), reportReasons: {}, useIpRegion: () => null, useIsBlocked: () => state.blocked,
}))
vi.mock('../../../apps/desktop/src/lib/replica', () => ({
  useReplica: () => state.reading, valueOf: (reading: { value?: unknown }) => reading.value,
}))
vi.mock('../../../apps/desktop/src/components/toastContext', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const { useSafetyActions } = await import('../../../apps/desktop/src/components/safety/useSafety')
const { topicAnchorLine } = await import('../../../apps/desktop/src/components/chat/topicAnchorModels')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
/** The buttons a page about a person would draw. */
function offered(): string[] {
  let keys: string[] = []
  const Page = () => { keys = useSafetyActions({ id: 'ann', name: 'Ann' }, false).map(one => one.key); return null }
  const root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Page)))
  act(() => root.unmount())
  return keys
}

beforeEach(() => { state.blocked = false; state.reading = { state: 'unknown' } })

it('offers no block until the moderation module answers', () => {
  expect(offered()).toEqual(['report'])
  state.reading = { state: 'error' }
  expect(offered()).toEqual(['report'])
  state.reading = { state: 'value', value: [{ code: 'spam', label: 'Spam' }] }
  expect(offered()).toEqual(['block', 'report'])
})

it('always offers to lift a block', () => {
  state.blocked = true
  expect(offered()).toEqual(['block', 'report'])
})

it('writes the generic word for a topic on a hidden message, also beside another topic', () => {
  const line = topicAnchorLine({ name: 'their words', message_count: 0, last_message_at: null }, {
    sourceContent: '', sourceHidden: true, disambiguate: true, genericLead: 'Topic', openedBy: null, activeAt: null,
    labels: { messageCount: String, openedBy: String, quiet: 'quiet' },
  })
  expect(line.lead).toBe('Topic')
})
