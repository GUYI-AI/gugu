import { useRef, useState, type RefObject } from 'react'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { useSessionInputAccount } from '@/lib/outbox/kinds/sessionInput'
import { Popover } from '../ui/Popover'
import { ComposerExpressionTrigger } from './ComposerAttachButton'
import ComposerExpressionPicker from './ComposerExpressionPicker'

type Draft = {
  editor: RefObject<PromptEditorRef | null>
  addFiles: (files: File[]) => void | Promise<void>
  attachable?: boolean
}

export function SessionExpressionButton(props: Draft) {
  const accountId = useSessionInputAccount()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <ComposerExpressionTrigger triggerRef={trigger} />
    {open && <SessionExpressionPicker {...props} key={accountId} mobile={false} accountId={accountId}
      anchor={() => trigger.current?.closest('[data-slot="composer"]') ?? null} onClose={() => setOpen(false)} />}
  </Popover.Root>
}

export function SessionExpressionPicker({ mobile, anchor, accountId, onClose, editor, addFiles, attachable = true }: Draft & {
  mobile: boolean
  anchor?: () => Element | null
  accountId: string | null
  onClose: () => void
}) {
  const toDraft = async (read: (signal: AbortSignal) => Promise<File>, signal: AbortSignal) => {
    const file = await read(signal)
    if (signal.aborted) return false
    await addFiles([file])
    return true
  }
  const shelfUserId = attachable ? accountId : null
  return <ComposerExpressionPicker mobile={mobile} anchor={anchor}
    accountId={accountId} shelfUserId={shelfUserId} onClose={onClose} onEmoji={emoji => editor.current?.insertText(emoji, 'selection')}
    onPackSticker={attachable ? toDraft : undefined}
    onSticker={shelfUserId ? (id, signal) => toDraft(async current => {
      const { stageStickerFile } = await import('@/lib/stickers/stickerLibraryRepository')
      return stageStickerFile(shelfUserId, id, current)
    }, signal) : undefined} />
}
