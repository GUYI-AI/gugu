import type { OpenTarget } from '@gugu/core/shared/ui/guguLink'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { LinkOpenOutcome } from '../session/shared/extensions/open-link'

/** What lib/ asks of the phone's App host (components/appSlot/phoneAppHost). */
export interface PhoneHostLinks {
  openPhoneLink(target: string | OpenTarget, source?: { message?: MessageItem }): Promise<LinkOpenOutcome>
  phoneLinkScheme(): string
}

let loader: (() => Promise<PhoneHostLinks>) | null = null

/**
 * The phone's App host is loaded on first use. The renderer entry (main.tsx) registers how to load it, so lib/ reaches
 * it without importing components/ (that import closed dependency cycles through the host).
 */
export function setPhoneHostLoader(load: () => Promise<PhoneHostLinks>): void {
  loader = load
}

export function loadPhoneHost(): Promise<PhoneHostLinks> {
  return loader ? loader() : Promise.reject(new Error('The phone App host loader is not registered'))
}
