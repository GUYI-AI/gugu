// @vitest-environment jsdom
// China edition: the server's content refusals are recognised in each shape they arrive in.
import { expect, it, vi } from 'vitest'
import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi'

vi.mock('@gugu/core/shared/region', async original => ({ ...await original<object>(), CN_BUILD: true }))

const { moderationRefusal } = await import('../../../apps/desktop/src/lib/moderationRefusal')

it("reads a refusal from the database's hint, wrapped or not, and from the attachments function's code", () => {
  const database = { message: 'content_rejected', code: '42501', hint: 'content_rejected' }
  expect(moderationRefusal(database)).toBe('content_rejected')
  expect(moderationRefusal(new Error(database.message, { cause: database }))).toBe('content_rejected')
  expect(moderationRefusal(new AttachmentsError('commit', 403, 'account_restricted', 'account_restricted'))).toBe('account_restricted')
  expect(moderationRefusal(new AttachmentsError('commit', 403, 'forbidden', 'forbidden'))).toBeNull()
})
