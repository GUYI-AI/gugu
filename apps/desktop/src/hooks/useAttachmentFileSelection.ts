import { useMemo } from 'react'
import { useMobileShell } from './useMobileShell'
import { fileTooLargeNotice } from '@/lib/files/fileLimitNotice'
import { isPastedScreenshot } from '@/lib/files/pastedScreenshot'
import { useFileSizeLimit } from '@/lib/files/fileSizeLimit'
import { createAttachmentFileSelection } from '@/lib/attachmentFileSelection'
import { notify } from '@/lib/notices'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'

export function useAttachmentFileSelection(attachments: readonly { id: string; file?: File }[], scope: unknown) {
  const mobile = useMobileShell()
  const limit = useFileSizeLimit()
  const { selection } = useMemo(() => ({ scope, selection: createAttachmentFileSelection(() => notify({
    key: 'mobile-attachment-limit', title: translateSessionMessage('composer.attachmentLimit'),
    tier: 'info', duration: 1500,
  })) }), [scope])
  selection.observe(attachments)
  return useMemo(() => ({
    /** `shrinks`: the file goes as a smaller copy, so its size here is not what is sent. */
    choose: (files: readonly File[], shrinks?: (file: File) => boolean) => {
      const over = limit === undefined ? [] : files.filter(file => file.size > limit && !shrinks?.(file) && !isPastedScreenshot(file))
      if (over.length) notify(fileTooLargeNotice(over, limit!))
      return selection.choose(over.length ? files.filter(file => !over.includes(file)) : files, mobile)
    },
    release: selection.release,
  }), [selection, mobile, limit])
}
