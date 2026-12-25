/** The account's record (its `user` settings row), so another device does not count or ask again. */
import { ownSettings, updateOwnSettingsKey } from '../ownSettings'
import type { StarRecord } from './rules'

const STAR_KEY = 'githubStarPrompt'
const ASKS_KEY = 'asks'

/** Absent = never shown. A malformed value throws: ❌ read as never shown and ask a second time. */
export function parseStar(value: unknown): StarRecord | null {
  if (value === undefined) return null
  const record = value as Partial<StarRecord> | null
  if (!record || typeof record.shownAt !== 'number') throw new Error('Invalid GitHub star prompt state')
  return record as StarRecord
}

export function parseDeliveryDays(value: unknown): readonly string[] {
  if (value === undefined) return []
  const days = (value as { deliveryDays?: unknown } | null)?.deliveryDays
  if (!Array.isArray(days) || !days.every((day) => typeof day === 'string')) throw new Error('Invalid asks state')
  return days
}

/** `fresh`: read the server's row, not the copy this window already holds. */
export async function readRecord(fresh = false) {
  const config = fresh ? await ownSettings.reread('user') : await ownSettings.fetch('user')
  return { star: parseStar(config[STAR_KEY]), days: parseDeliveryDays(config[ASKS_KEY]) }
}

/** Applied to the latest saved row, so two windows counting at once keep both days. */
export async function saveDeliveryDays(userId: string, add: (days: readonly string[]) => readonly string[]): Promise<readonly string[]> {
  const row = await updateOwnSettingsKey(userId, 'user', ASKS_KEY, (value) => ({ deliveryDays: add(parseDeliveryDays(value)) }))
  return parseDeliveryDays(row.config[ASKS_KEY])
}

export async function saveStarShown(userId: string, now: number): Promise<void> {
  await updateOwnSettingsKey(userId, 'user', STAR_KEY, () => ({ shownAt: now }))
}

export async function saveStarOpened(userId: string, now: number): Promise<void> {
  await updateOwnSettingsKey(userId, 'user', STAR_KEY, (value) => ({ ...parseStar(value), openedAt: now }))
}
