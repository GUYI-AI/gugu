import { beforeEach, expect, it } from 'vitest'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { chatPreviewText } from '../../../../apps/desktop/src/lib/systemNoticeText'

beforeEach(() => setLocalePreference('zh-CN'))

it.each([
  ['rateLimited', '我的模型账号被限流了，这条没回上，恢复后再发我一次。'],
  ['quota', '我的模型账号额度用完了，这条没回上，恢复后再发我一次。'],
  ['modelUnavailable', '我用的模型不可用，这条没回上，恢复后再发我一次。'],
  ['authentication', '我的模型账号没有授权，这条没回上，恢复后再发我一次。'],
  ['network', '我和模型服务的连接断开了，这条没回上，再发我一次试试。'],
  ['timeout', '模型响应超时，这条没回上，再发我一次试试。'],
] as const)('%s previews the approved reply instead of the legacy stored error', (reason, expected) => {
  expect(chatPreviewText({ last_message_notice: { kind: 'turn-failure', reason }, last_message_preview: 'legacy provider error' })).toBe(expected)
})

it('an unclassified failure previews what it says: the agent error as written', () => {
  expect(chatPreviewText({ last_message_notice: { kind: 'turn-failure', reason: 'generic' }, last_message_preview: 'Authentication required' })).toBe('Authentication required')
})
