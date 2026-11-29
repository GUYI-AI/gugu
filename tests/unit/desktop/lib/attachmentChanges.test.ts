// @vitest-environment node
// @@@attachment-changes — an open conversation's bubble re-reads its file from its row (chat:<id> brings the file's new
// state) and from this device's own copy; the account's message_file_changed reaches only a reader outside a
// conversation (a task's transcript), so no bubble hears the same arrival twice.
import { afterEach, expect, it } from 'vitest'
import { attachmentChangeCount, forgetAttachmentChanges, nextAttachmentChange, noteAttachmentChanged } from '../../../../apps/desktop/src/lib/attachmentChanges'

afterEach(() => forgetAttachmentChanges())

it('the account says the bytes arrived: a task transcript waiting on the message wakes, a bubble count does not move', async () => {
  const woke = nextAttachmentChange('m1')
  noteAttachmentChanged('m1', 'account')
  await woke
  expect(attachmentChangeCount('m1')).toBe(0)
})

it("this device's own copy became readable: both the bubble count and a waiting transcript move", async () => {
  const woke = nextAttachmentChange('m1')
  noteAttachmentChanged('m1', 'local')
  await woke
  expect(attachmentChangeCount('m1')).toBe(1)
})
