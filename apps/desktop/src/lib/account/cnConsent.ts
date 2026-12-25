import { useEffect, useSyncExternalStore } from 'react'
import type { User } from '@supabase/supabase-js'
import { supabase } from '../supabase'

/**
 * Mainland China edition: "I am 18 or over, and I agree to the terms and the privacy policy".
 * One state for the sign-in page's box and for whoever asks someone already signed in.
 * The tick lives in memory, on the page that shows the box. It goes to one account, the one a sign-in on that
 * page opens (`user_metadata.cn_consent`), and is gone with the page: it is never there for the next person.
 */
export const CN_CONSENT_VERSION = 'cn-1'
export type CnConsent = { version: string; accepted_at: string }

let ticked: CnConsent | null = null
const listeners = new Set<() => void>()

function set(next: CnConsent | null): void {
  ticked = next
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Whether the box is ticked right now; a submit handler reads this. */
export const cnConsentChecked = (): boolean => ticked !== null
export const useCnConsentChecked = (): boolean => useSyncExternalStore(subscribe, cnConsentChecked, cnConsentChecked)

export function setCnConsentChecked(checked: boolean): void {
  set(checked ? { version: CN_CONSENT_VERSION, accepted_at: new Date().toISOString() } : null)
}

/** Whether this account has agreed to the current version. */
export function cnConsentAccepted(user: Pick<User, 'user_metadata'>): boolean {
  const consent: unknown = user.user_metadata.cn_consent
  return (consent as Partial<CnConsent> | undefined)?.version === CN_CONSENT_VERSION
}

/** The sign-in page calls this: a tick left on a page that closed is not found ticked again. */
export function useCnConsentSignInPage(): void {
  useEffect(() => () => set(null), [])
}

/**
 * The sign-in's success path calls this with the account its code just opened, while the client's session is that
 * account and before anything can take the page down. The tick is taken at once, so it can land on no other account.
 * If the write fails, the account has not agreed and is asked again.
 */
export async function recordCnConsent(user: Pick<User, 'user_metadata'>): Promise<void> {
  const consent = ticked
  set(null)
  if (!consent || cnConsentAccepted(user)) return
  const { error } = await supabase.auth.updateUser({ data: { cn_consent: consent } })
  if (error) throw error
}
