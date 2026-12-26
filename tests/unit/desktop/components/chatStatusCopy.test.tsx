// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebhookTargetsSummary } from '@/components/chat/WebhookTargets'
import { MessageFilePreviewPanel } from '@/components/chat/MessageFilePreviewPanel'
import { getLocaleSnapshot, i18n, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const previous = getLocaleSnapshot().preference
let h: ReturnType<typeof createReactHarness>
beforeEach(() => { h = createReactHarness() })
afterEach(() => { h.cleanup(); setLocalePreference(previous) })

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

it.each(['zh-CN', 'en-US'] as const)('%s: leaving a topic does not imply leaving the group', async locale => {
  setLocalePreference(locale)
  await renderWithAppProviders(h, <WebhookTargetsSummary topic ids={['left']} members={[]} onEdit={vi.fn()} />)
  const alert = h.container.querySelector('[role="alert"]')?.textContent
  expect(alert).toContain(locale === 'zh-CN' ? '接收成员均已退出话题' : 'All recipients have left the topic')
  expect(h.container.textContent).not.toContain(locale === 'zh-CN' ? '已退群' : 'Left the group')
})
