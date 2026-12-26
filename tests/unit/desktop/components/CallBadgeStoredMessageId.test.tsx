// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CallBadge } from '../../../../apps/desktop/src/components/chat/CallBadge'
import { createReactHarness } from '../../../support/testHarness'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup() })

const chat = 'a70e3d10-5ece-44dc-aead-6df38ddc470b'
const call = (message_id: string) => ({ chat_id: chat, message_id, seq: 1, created_at: '2026-12-23T00:00:00Z', preview: 'hi' })

it.each([
  ['a UUID', '8f7f1e10-8e10-4302-b5e4-3586996b4741', `gugu-chat://${chat}/8f7f1e10-8e10-4302-b5e4-3586996b4741`],
  // The server writes the greeting after a friend request is accepted under this id.
  ['a friend-accept greeting', 'friend-accept:ca0f5e76-3550-4930-ab80-111c797d9004', `gugu-chat://${chat}`],
])('links the unread call when its message id is %s', async (_label, id, href) => {
  await harness.render(<CallBadge count={1} latest={call(id)} />)
  expect(harness.container.querySelector('a')?.getAttribute('href')).toBe(href)
})

it('retains the phone limit and fits three digits on desktop', async () => {
  await harness.render(<CallBadge count={222} mobile />)
  expect(harness.container.textContent).toBe('99+')
  expect(harness.container.querySelector('[data-chat-count]')).toBeNull()
  await harness.render(<CallBadge count={222} />)
  expect(harness.container.querySelector('[data-chat-count]')?.textContent).toBe('222')
  await harness.render(<CallBadge count={1000} latest={call('message')} />)
  expect(harness.container.querySelector('a [data-chat-count]')?.textContent).toBe('…')
})
