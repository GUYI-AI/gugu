import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { i18n } from '../../i18n'
import { downloadAttachment, saveAttachment, sourceKeyOf } from '../../lib/attachmentBytes'
import { saveWithFeedback } from '../../lib/files/saveFeedback'

/** #2581 「下载」 on a send of several files saves each of its files, one after another, as one save. */
export async function downloadSendFiles(members: readonly MessageItem[]): Promise<void> {
  const files = members.flatMap((member) => {
    const file = parseAttachmentContent(member.content, member)
    return file && file.source.kind !== 'gone' ? [file] : []
  })
  if (files.length < 2) {
    for (const file of files) await downloadAttachment(file.source, file.fileName)
    return
  }
  const name = i18n.t('save.files', { ns: 'messaging', count: files.length })
  await saveWithFeedback(files.map((file) => sourceKeyOf(file.source)).join('|'), name, async (task) => {
    let saved = false
    let announced = true
    for (const [index, file] of files.entries()) {
      // Each file is an equal share of the figure.
      const progress = (done: number, total: number) => { if (total) task.progress(index * 1000 + Math.round(done / total * 1000), files.length * 1000) }
      const result = await saveAttachment({ ...task, progress }, file.source, file.fileName)
      progress(1, 1)
      saved ||= result.saved
      announced &&= !result.saved || !!result.announced
    }
    return { saved, announced }
  })
}
