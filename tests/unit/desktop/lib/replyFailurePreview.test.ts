import { beforeEach, expect, it } from 'vitest'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { chatPreviewText } from '../../../../apps/desktop/src/lib/systemNoticeText'

beforeEach(() => setLocalePreference('zh-CN'))

it.each(['rateLimited', 'quota', 'authentication', 'generic'] as const)('a %s failure previews the error as the row stores it', reason => {
  const raw = 'API Error: Request rejected (429) · This request would exceed your rate limit.'
  expect(chatPreviewText({ last_message_notice: { kind: 'turn-failure', reason }, last_message_preview: raw })).toBe(raw)
})
