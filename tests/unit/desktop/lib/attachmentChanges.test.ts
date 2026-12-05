// @vitest-environment node
// @@@attachment-changes — an open conversation's bubble re-reads its file from its row (chat:<id> brings the file's new
// state) and from this device's own copy; the account's message_file_changed reaches only a reader outside a
// conversation (a task's transcript), so no bubble hears the same arrival twice.
import { expect, it } from 'vitest'
import { attachmentChangeCount, nextAttachmentChange, noteAttachmentChanged } from '../../../../apps/desktop/src/lib/attachmentChanges'

it('the account says the bytes arrived: a task transcript waiting on the message wakes, a bubble count does not move', async () => {
  const woke = nextAttachmentChange('m1')
  noteAttachmentChanged('m1', 'account')
  await woke
  expect(attachmentChangeCount('m1')).toBe(0)
})

it("this device's own copy became readable: both the bubble count and a waiting transcript move", async () => {
  const woke = nextAttachmentChange('m2')
  noteAttachmentChanged('m2', 'local')
  await woke
  expect(attachmentChangeCount('m2')).toBe(1)
})
