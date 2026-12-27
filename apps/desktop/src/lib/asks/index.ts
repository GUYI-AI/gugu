/**
 * Asking the person for a favour (today: a GitHub star). The rest of the app says one thing here: the person opened
 * something an agent delivered to them. What counts and when to ask (rules.ts, deliveries.ts), the account's record
 * (state.ts), whether now is a bad moment (quiet.ts) and the card (githubStarCard.tsx) all stay in this folder.
 */
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseGuguLink } from '@gugu/core/shared/ui/guguLink'
import { platform } from '../../platform'
import { readIdentityDirectoryBridge } from '../account/identityDirectoryBridge'
import { rendererLogger } from '../log'

const log = rendererLogger('asks')

/** `message`: the one the thing was opened from. `link`: what was clicked, when it was a link in its words. */
export function noteDeliveryOpened(message: MessageItem | undefined, link?: string): void {
  // Desktop only: the repository opens in a browser that is likely signed in to GitHub.
  if (platform.kind !== 'electron' || !message?.sender_user_id) return
  if (link !== undefined && parseGuguLink(link)?.kind !== 'file') return
  if (readIdentityDirectoryBridge()?.getSnapshot()?.[message.sender_user_id]?.type !== 'agent') return
  // Loaded only when it counts: the places that report a delivery do not carry the account's settings with them.
  void import('./deliveries').then(({ countDelivery }) => countDelivery(message.chat_id))
    .catch((error: unknown) => log.error({ error: String(error) }, 'count an opened delivery failed'))
}
