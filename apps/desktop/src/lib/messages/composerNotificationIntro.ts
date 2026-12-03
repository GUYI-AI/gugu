import { useEffect } from 'react'
import { ownSettings, updateOwnSettingsKey, useOwnUserSetting } from '../ownSettings'
import { useDevicePreferences } from '../devicePreferences'
import { rendererLogger } from '../log'

/**
 * The composer's "Who will be notified" explanation is shown once per account, like the product tour and the first-run
 * hints: a key of the account's own `user` settings row, so closing it in one composer, window or device closes it in
 * every other. Any close counts (Got it, a click elsewhere, Escape, picking a recipient): what the person saw is seen.
 */
const KEY = 'composerNotificationIntro'
const log = rendererLogger('composer-notification-intro')

/** Absent = not seen yet. A malformed value throws: ❌ quietly showing the card again. */
export function parseComposerNotificationIntroSeen(config: Record<string, unknown>): boolean {
  const value = config[KEY]
  if (value === undefined) return false
  if (value !== 'seen') throw new Error('Invalid composer notification intro state')
  return true
}

/** Seen at once on every composer of this account here; then stored on the account (the saved row comes back). */
export function markComposerNotificationIntroSeen(userId: string): void {
  if (ownSettings.key('user')) ownSettings.set(['user'], (config) => (config ? { ...config, [KEY]: 'seen' } : config))
  updateOwnSettingsKey(userId, 'user', KEY, () => 'seen').catch((error: unknown) => {
    log.error({ error: String(error) }, 'composer notification intro not stored on the account')
  })
}

/**
 * true while unread or unreadable: the card waits for the account's answer (❌ showing it on a guess).
 * Carry-over: a device that said "Got it" before the account kept it (devicePreferences.composerListeningIntroSeen) writes
 * `seen` onto the account once; from then on only the account is read.
 */
export function useComposerNotificationIntroSeen(userId: string | null | undefined): boolean {
  const reading = useOwnUserSetting(userId ?? null, parseComposerNotificationIntroSeen)
  const seenOnDevice = useDevicePreferences().composerListeningIntroSeen
  const carry = !!userId && reading.state === 'value' && !reading.value && seenOnDevice
  useEffect(() => { if (carry && userId) markComposerNotificationIntroSeen(userId) }, [carry, userId])
  return reading.state === 'value' ? reading.value || seenOnDevice : true
}
