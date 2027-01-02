import { edition } from '@gugu/edition/renderer'

const none: NonNullable<NonNullable<typeof edition.chat>['useStickers']> = () => null
const useGiven = edition.chat?.useStickers ?? none

/** The organization's stickers, where a picked one can be sent. `shown`: their tab is open. */
export function useOwnStickers(shown: boolean, send?: (read: (signal: AbortSignal) => Promise<File>, signal: AbortSignal) => Promise<boolean>) {
  const given = useGiven(shown)
  return send && given ? { ...given, send } : null
}
