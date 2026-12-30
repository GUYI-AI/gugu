// @@@transfer-full: one table says a used-up transfer allowance, wherever it surfaces.
import { expect, it } from 'vitest'
import { AttachmentsError, retryableAttachmentError } from '@gugu/core/cloud/attachmentsApi'
import { ORIGINAL_CHANGED } from '@gugu/core/cloud/declaredUploads'
import { transferBudgetText } from '@/lib/files/transferBudgetText'
import { failureWords } from '@/lib/failureWords'
import { messageForUser } from '@/lib/userFacingError'
import { chatSendFailureReason } from '@/components/chat/chatSendFailureNotice'
import { uploadFailureReason } from '@/components/chat/uploadFailureReason'
import { bridgeFailure } from '@/session/shared/extensions/bridge-protocol'
import { refusalCode, refusalDetail } from '@/session/shared/extensions/app-files-errors'
import { i18n } from '@/i18n/runtime'

const downloadFull = () => new AttachmentsError('file-download', 429, 'account_download_full', 'File transfer account download quota is exhausted')
const storageFull = () => new AttachmentsError('declare', 429, 'group_storage_full', 'File transfer group storage quota is exhausted')
const t = i18n.getFixedT(null, 'messaging') as unknown as Parameters<typeof chatSendFailureReason>[1]

it('says each scope and kind in the reader\'s words', () => {
  expect(transferBudgetText(downloadFull())).toBe('本账号本月的文件下载额度已用完。')
  expect(transferBudgetText(storageFull())).toBe('这个群的文件存储已满，文件无法上传。')
  expect(transferBudgetText({ code: 'global_download_full' })).toBe('本月文件下载已达到服务上限。')
  expect(transferBudgetText(new AttachmentsError('file-download', 429, 'rate_limited', 'slow down'))).toBeNull()
})

it('is what every toast says through messageForUser, a persisted code too, not the server\'s prose', () => {
  expect(messageForUser(downloadFull())).toBe('本账号本月的文件下载额度已用完。')
  expect(messageForUser(downloadFull(), { fallback: 'x', scope: 'test' })).toBe('本账号本月的文件下载额度已用完。')
  expect(messageForUser('group_storage_full')).toBe('这个群的文件存储已满，文件无法上传。')
})

it('a send refused for storage says so, ❌ "too many sends" (a 429 too)', () => {
  expect(chatSendFailureReason(storageFull(), t)).toBe('这个群的文件存储已满，文件无法上传。')
  expect(chatSendFailureReason(new AttachmentsError('declare', 429, 'rate_limited', 'slow down'), t)).toBe(t('composer.failureReason.busy'))
})

it('an upload behind a sent message that stopped for storage says so; an original that changed says that; nothing else is said', () => {
  expect(uploadFailureReason('account_storage_full', t)).toBe('本账号的文件存储额度已用完，文件无法上传。')
  expect(uploadFailureReason(ORIGINAL_CHANGED, t)).toBe(t('attachmentView.uploadOriginalChanged'))
  expect(uploadFailureReason('File transfer account storage quota is exhausted', t)).toBeUndefined()
  expect(uploadFailureReason(undefined, t)).toBeUndefined()
})

it('an App is told `unavailable`, with which allowance in its detail, on reads and on writes', () => {
  expect(bridgeFailure(downloadFull())).toEqual({ code: 'unavailable', message: downloadFull().message, detail: { reason: 'transfer-full', scope: 'account', kind: 'download' } })
  expect(refusalCode(storageFull())).toBe('unavailable')
  expect(refusalDetail(storageFull())).toEqual({ reason: 'transfer-full', scope: 'group', kind: 'storage' })
})

it('explains a missing transfer configuration without retrying it as an outage', () => {
  const error = new AttachmentsError('upload', 503, 'not_configured', 'File transfer is not configured', 'file_transfer_not_configured')
  const explanation = '服务器尚未配置文件传输，请联系管理员完成配置。'
  expect(chatSendFailureReason(error, t)).toBe(explanation)
  expect(failureWords('file_transfer_not_configured')).toBe(explanation)
  expect(uploadFailureReason('file_transfer_not_configured', t)).toBe(explanation)
  expect(messageForUser(new Error('wrapped', { cause: { hint: 'file_transfer_not_configured' } }))).toBe(explanation)
  expect(transferBudgetText({ code: 'not_configured' })).toBeNull()
  expect(retryableAttachmentError(error)).toBe(false)
  expect(retryableAttachmentError(new AttachmentsError('upload', 503, 'busy', 'Try later'))).toBe(true)
})

it('does not call an ambiguous legacy storage outage a missing transfer setting', () => {
  const temporary = new AttachmentsError('upload', 503, 'not_configured', 'Supabase attachment storage request failed')
  expect(transferBudgetText(temporary)).toBeNull()
  expect(retryableAttachmentError(temporary)).toBe(true)
})
