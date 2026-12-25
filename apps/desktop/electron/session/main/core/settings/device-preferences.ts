import { log } from '@main/lib/logger';
import { z } from 'zod';
import {
  adoptStoredPreferences,
  DEVICE_PREFERENCES_FACTORY,
  VOICE_INPUT_LANGUAGES,
  type DevicePreferences,
  type StoredPreferenceName,
  type StoredPreferenceStrings,
} from '../../../../../shared/device-preferences';
import { localStorageKeysMoved, noteLocalStorageKeysMoved, readDevicePreferencesDelta, writeDevicePreferencesDelta } from './device-preferences-record';
import { computeDelta, isPlainObject } from './utils';

/**
 * @@@device-preferences — main's side (shared/device-preferences.ts): this computer's preferences, read and written by the
 * desktop window alone; the first-frame answer with the one-time move of the old localStorage keys; and the followers in
 * the host (theme, language, tray badge) told of every change. ❌ Not an app setting: those are the account's, and the
 * process that answers them may be the account's own, which has no device preferences (device-preferences-record.ts).
 */
const devicePreferencesSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  locale: z.enum(['system', 'zh-CN', 'en-US']),
  voiceInputLanguage: z.enum(VOICE_INPUT_LANGUAGES).default('follow'),
  voiceInputModel: z.string().min(1).nullable().default(null),
  sidebarTint: z.boolean(),
  trayBadge: z.boolean(),
  chatMessages: z.boolean(),
  chatSound: z.boolean(),
  meetingReminder: z.boolean(),
  composerListeningHint: z.boolean().default(true),
  composerMentionHint: z.boolean().default(true),
  groupDetailsEntryHint: z.boolean().nullable().default(null),
  composerListeningIntroSeen: z.boolean().default(false),
}) satisfies z.ZodType<DevicePreferences>;

const listeners = new Set<(preferences: DevicePreferences) => void>();

export function onDevicePreferencesChanged(listener: (preferences: DevicePreferences) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function tellListeners(preferences: DevicePreferences): void {
  for (const listener of listeners) {
    try {
      listener(preferences);
    } catch (error) {
      log.error('a device preferences follower failed', { error: String(error) });
    }
  }
}

/** The stored fields over the factory values. */
export function devicePreferencesNow(): DevicePreferences {
  const stored = readDevicePreferencesDelta();
  return isPlainObject(stored) ? { ...DEVICE_PREFERENCES_FACTORY, ...stored } : DEVICE_PREFERENCES_FACTORY;
}

/** Stores the page's preferences and answers them as stored; only what differs from the factory values is kept. */
export function writeDevicePreferences(next: unknown): DevicePreferences {
  const delta = computeDelta(devicePreferencesSchema.parse(next), { ...DEVICE_PREFERENCES_FACTORY });
  writeDevicePreferencesDelta(Object.keys(delta).length ? delta : null);
  const preferences = devicePreferencesNow();
  tellListeners(preferences);
  return preferences;
}

/**
 * Preload's first-frame request: adopt what the old keys hold where main has no value of its own, then answer. A key
 * main cannot read is said and settled (it would be refused again on every start). The move runs once: the record notes
 * it after the adopted values (killed in between, the next start adopts nothing new: main has those fields by then).
 * A failed write throws: the caller answers null and the keys stay. Keys that come again after the move (preload's
 * deletion is a localStorage write, lost if the app is killed before it reaches the disk) are settled without being
 * read: a value chosen since then stays.
 */
export function answerDevicePreferences(
  stored: StoredPreferenceStrings
): { devicePreferences: DevicePreferences; settled: StoredPreferenceName[] } {
  const sent = Object.keys(stored) as StoredPreferenceName[];
  if (sent.length === 0 || localStorageKeysMoved()) {
    return { devicePreferences: devicePreferencesNow(), settled: sent };
  }
  const raw = readDevicePreferencesDelta();
  const adoption = adoptStoredPreferences(stored, (field) => isPlainObject(raw) && field in raw);
  for (const name of adoption.unreadable) {
    log.error('an old device preference is unreadable; it is dropped and the setting keeps its value', { name, stored: stored[name] });
  }
  if (Object.keys(adoption.patch).length > 0) writeDevicePreferences({ ...devicePreferencesNow(), ...adoption.patch });
  noteLocalStorageKeysMoved();
  return { devicePreferences: devicePreferencesNow(), settled: adoption.settled };
}
