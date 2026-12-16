// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { MessageBody } from '@/components/chat/MessageBody'
import { i18n } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import { serializeWidgetMessage } from '@gugu/core/shared/ui/widgetModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

async function render(overrides: Partial<MessageItem>) {
  await renderWithAppProviders(harness, <MessageBody
    message={message(overrides)}
    compact={false}
    isGroup={false}
    senderName="Sender"
    time={null}
  />)
  return harness.container
}

it('recognizes a voice attachment before the generic attachment fallback', async () => {
  const body = await render({ content_type: 'attachment', content: '[附件] memo.wav (audio/wav)\n[语音] durationMs=2400\n[转写] Deliver the summary.' })
  expect(body.textContent).toContain('memo.wav')
  expect(body.textContent).toContain('Deliver the summary.')
  expect(body.textContent).toContain('0:02')

  await render({ content_type: 'attachment', content: 'An attachment without a readable envelope' })
  expect(body.textContent).toBe(i18n.t('messaging:message.attachment'))
})

it('draws a legacy quote below its reply with the original speaker', async () => {
  const body = await render({ content: '> [Original speaker]: An excerpt\n\nA reply' })
  const text = body.textContent ?? ''
  expect(text).toMatch(/A reply.*Original speaker.*An excerpt/)
})
