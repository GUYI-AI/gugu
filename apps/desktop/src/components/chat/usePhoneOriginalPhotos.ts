import { useRef, useState } from 'react'
import type { PendingAttachment } from './useChatDraft'

export const sendsOriginal = (pending: readonly PendingAttachment[]) => pending.some(item => item.photo?.original === item.file)

type Choice = { key: string; hasFiles: boolean; original: boolean }

/** The phone composer's attachment footer can choose Original even before the first photo has loaded. */
export function usePhoneOriginalPhotos(key: string, attachments: readonly PendingAttachment[]) {
  const hasFiles = attachments.length > 0
  const [choice, setChoice] = useState<Choice | null>(null)
  let current = choice
  if (choice?.key !== key || choice.hasFiles !== hasFiles) {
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
