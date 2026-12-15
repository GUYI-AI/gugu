import { expect, it } from 'vitest'
import { transferBudgetFull } from '../../../../packages/core/src/cloud/transferBudget'
import { AttachmentsError } from '../../../../packages/core/src/cloud/attachmentsApi'

it('names the used-up allowance on the error, on what it wraps, or as a bare persisted code; nothing else', () => {
  expect(transferBudgetFull(new AttachmentsError('file-download', 429, 'account_download_full', 'File transfer account download quota is exhausted'))).toEqual({ scope: 'account', kind: 'download' })
  expect(transferBudgetFull(Object.assign(new Error('rebuilt across IPC'), { status: 429, code: 'group_storage_full' }))).toEqual({ scope: 'group', kind: 'storage' })
  expect(transferBudgetFull(new Error('wrapped', { cause: { code: 'global_download_full' } }))).toEqual({ scope: 'global', kind: 'download' })
  expect(transferBudgetFull('account_storage_full')).toEqual({ scope: 'account', kind: 'storage' })
  for (const other of [new AttachmentsError('file-download', 429, 'rate_limited', 'slow down'), { code: 'device_full' }, 'account_upload_full', 'File transfer account download quota is exhausted', null, undefined])
    expect(transferBudgetFull(other)).toBeNull()
})
