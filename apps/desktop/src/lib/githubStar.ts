import { ownSettings, updateOwnSettingsKey } from './ownSettings'

export const GUGU_REPO_URL = 'https://github.com/GUYI-AI/gugu'

/**
 * 「在 GitHub 上点 Star」卡(owner 12-05):走完功能栏导览(点到最后一步的「完成」,❌ 跳过)那一刻出现一次;
 * 在右上角那一叠里收起的,7 天后打开咕咕时再出现一次;最多两次。点了 Star 就再也不出现。记在账号上,换设备也算数。
 */
export type GithubStarState = { shows: number; lastShownAt: number; starred: boolean }
const KEY = 'githubStarPrompt'
export const STAR_REMIND_AFTER_MS = 7 * 24 * 60 * 60 * 1000
const MAX_SHOWS = 2

/** 没有 = 没出现过。格式坏了 throw:❌ 当成没出现过、再打扰一遍。 */
export function parseGithubStarState(config: Record<string, unknown>): GithubStarState | null {
  const value = config[KEY]
  if (value === undefined) return null
  const record = value as Record<string, unknown> | null
  if (!record || typeof record.shows !== 'number' || typeof record.lastShownAt !== 'number' || typeof record.starred !== 'boolean') {
    throw new Error('Invalid GitHub star prompt state')
  }
  return { shows: record.shows, lastShownAt: record.lastShownAt, starred: record.starred }
}

/** `tourDone`: the tour was just finished. `launch`: Gugu opened (the reminder). */
export function shouldOfferStar(state: GithubStarState | null, moment: 'tourDone' | 'launch', now: number): boolean {
  if (state?.starred || (state?.shows ?? 0) >= MAX_SHOWS) return false
  if (moment === 'tourDone') return !state || state.shows === 0
  return state !== null && state.shows === 1 && now - state.lastShownAt >= STAR_REMIND_AFTER_MS
}

export async function readGithubStarState(): Promise<GithubStarState | null> {
  return parseGithubStarState(await ownSettings.reread('user'))
}

/** The card was put on screen: counted at once, so quitting with it open still counts as a showing. */
export function recordStarShown(userId: string, now: number): Promise<unknown> {
  return updateOwnSettingsKey(userId, 'user', KEY, (current) => {
    const before = parseGithubStarState({ [KEY]: current })
    return { shows: (before?.shows ?? 0) + 1, lastShownAt: now, starred: before?.starred ?? false }
  })
}

export function recordStarred(userId: string): Promise<unknown> {
  return updateOwnSettingsKey(userId, 'user', KEY, (current) => {
    const before = parseGithubStarState({ [KEY]: current })
    return { shows: before?.shows ?? 1, lastShownAt: before?.lastShownAt ?? Date.now(), starred: true }
  })
}
