import { useSyncExternalStore } from 'react'
import type { User } from '@supabase/supabase-js'
import { supabase } from '../supabase'

/**
 * Mainland China edition: "I am 18 or over, and I agree to the terms and the privacy policy".
 * One state for the sign-in page's box and for whoever asks someone already signed in.
 * Before sign-in the tick lives in memory only, so the box is never found already ticked after a restart;
 * signing in writes it to the account (`user_metadata.cn_consent`).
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

/** Writes the tick to the signed-in account and uses it up, so it is not there for the next person to sign in. */
export async function recordCnConsent(user: Pick<User, 'user_metadata'>): Promise<void> {
  const consent = ticked
  if (!consent) return
  if (!cnConsentAccepted(user)) {
    const { error } = await supabase.auth.updateUser({ data: { cn_consent: consent } })
    if (error) throw error
  }
  set(null)
}
