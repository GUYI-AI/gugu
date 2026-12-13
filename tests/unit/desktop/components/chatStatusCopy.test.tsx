// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { turnFailureMarker } from '@gugu/core/shared/ui/systemNotice'
import { SystemMessageNotice } from '@/components/chat/SystemMessageNotice'
import { WebhookTargetsSummary } from '@/components/chat/WebhookTargets'
import { MessageFilePreviewPanel } from '@/components/chat/MessageFilePreviewPanel'
import { getLocaleSnapshot, i18n, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import { createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'

const previous = getLocaleSnapshot().preference
let h: ReturnType<typeof createReactHarness>
beforeEach(() => { h = createReactHarness() })
afterEach(() => { h.cleanup(); setLocalePreference(previous) })

it.each(['zh-CN', 'en-US'] as const)('%s: an unnamed agent failure is not attributed to the personal assistant', async locale => {
  setLocalePreference(locale)
  const row = message({ id: 'failed', content_type: 'system', sender_user_id: 'unlisted', client_message_id: turnFailureMarker('failed', 'network') })
  await renderWithAppProviders(h, <SystemMessageNotice message={row} />, { contacts: { contacts: [] } })
  expect(h.container.querySelector('.tfc-name')?.textContent).toBe(locale === 'zh-CN' ? '智能体' : 'Agent')
})

it.each(['zh-CN', 'en-US'] as const)('%s: the webhook warning identifies recipients instead of a protocol code', async locale => {
  setLocalePreference(locale)
  await renderWithAppProviders(h, <WebhookTargetsSummary ids={['left']} members={[]} onEdit={vi.fn()} />)
  const alert = h.container.querySelector('[role="alert"]')?.textContent
  expect(alert).toContain(locale === 'zh-CN' ? '接收成员均已退出群聊' : 'All recipients have left the group')
  expect(alert).not.toContain('409')
})

it.each(['zh-CN', 'en-US'] as const)('%s: a stalled transfer keeps its progress and explains that reading will resume', async locale => {
  setLocalePreference(locale)
  await h.render(<MessageFilePreviewPanel file={{ fileName: 'notes.txt', sizeBytes: 48, mimeType: 'text/plain' }}
    kind="text" content={null} loading loadingFraction={0.25} loadingLabel={i18n.t('chatArea.filePreview.stalled', { ns: 'messaging' })} onClose={vi.fn()} />)
  expect(h.container.querySelector('progress')?.value).toBe(0.25)
  expect(h.container.textContent).toContain(locale === 'zh-CN' ? '文件传输暂停' : 'File transfer paused')
})
