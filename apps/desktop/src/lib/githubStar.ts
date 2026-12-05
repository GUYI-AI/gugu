import { ownSettings, updateOwnSettingsKey } from './ownSettings'

export const GUGU_REPO_URL = 'https://github.com/GUYI-AI/gugu'

/**
 * 「在 GitHub 上点 Star」卡(owner 12-05):走完功能栏导览(点到最后一步的「完成」,❌ 跳过)那一刻出现,一个账号只出现一次。
 * 「稍后」/ ✕ 收进铃铛,不再另找时机提醒。记在账号上,换设备也算数。
 */
export type GithubStarState = { shownAt: number }
const KEY = 'githubStarPrompt'

/** 没有 = 没出现过。格式坏了 throw:❌ 当成没出现过、再打扰一遍。 */
export function parseGithubStarState(config: Record<string, unknown>): GithubStarState | null {
  const value = config[KEY]
  if (value === undefined) return null
  const record = value as Record<string, unknown> | null
  if (!record || typeof record.shownAt !== 'number') throw new Error('Invalid GitHub star prompt state')
  return { shownAt: record.shownAt }
}

export function shouldOfferStar(state: GithubStarState | null): boolean {
  return state === null
}

export async function readGithubStarState(): Promise<GithubStarState | null> {
  return parseGithubStarState(await ownSettings.reread('user'))
}

/** The card was put on screen: counted at once, so quitting with it open still counts as its one showing. */
export function recordStarShown(userId: string, now: number): Promise<unknown> {
  return updateOwnSettingsKey(userId, 'user', KEY, () => ({ shownAt: now }))
}
