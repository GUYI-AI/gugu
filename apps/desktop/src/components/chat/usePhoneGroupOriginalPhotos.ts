import { useRef, useState } from 'react'
import type { PendingAttachment } from './useChatDraft'

export const sendsOriginal = (pending: readonly PendingAttachment[]) => pending.some(item => item.photo?.original === item.file)

type Choice = { key: string; hasFiles: boolean; original: boolean }

/** The signed group's footer can choose Original even before the first photo has loaded. Other surfaces use the draft tile. */
export function usePhoneGroupOriginalPhotos(key: string | null, attachments: readonly PendingAttachment[]) {
  const hasFiles = attachments.length > 0
  const [choice, setChoice] = useState<Choice | null>(null)
  let current = choice
  if (key === null) {
    current = null
  } else if (choice?.key !== key || choice.hasFiles !== hasFiles) {
    current = { key, hasFiles, original: choice?.key === key ? hasFiles && choice.original : sendsOriginal(attachments) }
  }
  if (current !== choice) setChoice(current)
  const currentChoice = useRef(current)
  currentChoice.current = current
  return {
    currentChoice,
    original: current?.original ?? false,
    select: (original: boolean) => { if (current) setChoice({ ...current, original }) },
  }
}
