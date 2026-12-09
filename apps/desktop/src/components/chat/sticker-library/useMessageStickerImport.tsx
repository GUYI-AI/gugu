import { lazy, Suspense, useEffect, useState } from 'react'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { stickerSourceIsEligible, type ChatStickerAnchor } from '@/lib/stickers/stickerLibraryModels'
import { observeRendererSession } from '@/lib/sessionPublication'

const StickerMessageImport = lazy(() => import('./StickerMessageImport'))

export function useMessageStickerImport(userId: string | undefined, anchor: ChatStickerAnchor, media: ParsedAttachment | null, canSave: boolean) {
  const [target, setTarget] = useState<{ userId: string; anchor: ChatStickerAnchor; attachment: ParsedAttachment }>()
  const eligible = canSave && userId && media && stickerSourceIsEligible(media)
  const current = eligible && target?.userId === userId && target?.anchor.messageId === anchor.messageId && target.anchor.chatId === anchor.chatId ? target : null

  useEffect(() => {
    if (!target) return
    if (!current) { setTarget(undefined); return }
    return observeRendererSession(({ session }) => { if (session?.user.id !== target.userId) setTarget(undefined) })
  }, [target, current])

  return {
    onSaveSticker: eligible ? () => setTarget({ userId, anchor, attachment: media }) : undefined,
    dialog: current && <Suspense fallback={null}>
      <StickerMessageImport userId={current.userId} anchor={current.anchor} attachment={current.attachment} onClose={() => setTarget(undefined)} />
    </Suspense>,
  }
}
