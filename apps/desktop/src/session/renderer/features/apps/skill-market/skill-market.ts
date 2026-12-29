// #skill-market The skill market's data (Skills → Market, desktop and phone): the catalog from the official
// `skill-market` function (skills.sh and GitHub behind one shared cache), and the install state of each
// skill on each computer (its skill library, `skillLibrary.installFromMarket` on that computer).
import { useRef } from 'react'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { refreshFailure, replica, retryOf, useReplica, useReplicas, valueOf } from '@/lib/replica'
import { useDebounce } from '@renderer/lib/hooks/useDebounce'
import type { SessionTranslate } from '@renderer/localization/use-session-messages'
import { libraryHostOf } from '@renderer/features/library/library-host'
import type { LibrarySkill } from '@shared/skill-library'
import { librarySkills } from '@renderer/features/apps/installed/use-skill-library'
import { MarketPlace, type MarketListing } from '@renderer/features/apps/panel/market-listing'

/** A catalog row: skills.sh's id is `<owner>/<repo>/<skill>`, `source` the GitHub repository. */
export type MarketSkill = {
  id: string; source: string; skill: string; name: string; installs: number; official: boolean
  /** The publisher's avatar by its own address, where the market has looked it up. */
  avatar?: string
}
/** One check skills.sh shows (Gen Agent Trust Hub, Socket, Snyk, Runlayer, ZeroLeaks). */
export type SkillAudit = { provider: string; status: string; riskLevel: string | null; summary: string }
/** A skill's page: the folder at the repository's current commit; `audits` null = the checks could not be read now. */
export type MarketSkillDetail = MarketSkill & {
  installs: number | null; description: string; commit: string; dir: string; updatedAt: string | null; skillMd: string
  audits: SkillAudit[] | null; siblings: MarketSkill[]
}
/** `counts`: how many each category holds; a search's answer has none. */
type Page = { items: MarketSkill[]; total: number; counts?: Record<string, number> }

/** Why the market answered nothing: `busy` (the shared budget for this minute is spent), `missing`, the rest `offline`. */
export class SkillMarketError extends Error {
  constructor(readonly kind: 'busy' | 'missing' | 'offline') { super(`skill-market:${kind}`) }
}

async function ask<T>(params: Record<string, string>, server = getSupabaseUrl()): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${server.replace(/\/$/, '')}/functions/v1/skill-market?${new URLSearchParams(params)}`)
  } catch {
    throw new SkillMarketError('offline')
  }
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null
  if (response.ok && body) return body
  throw new SkillMarketError(body?.error === 'busy' ? 'busy' : body?.error === 'missing' ? 'missing' : 'offline')
}

/** The categories the function cuts the ranking into, plus skills.sh's own official flag. */
export const SKILL_CATEGORIES = ['all', 'official', 'office', 'writing', 'design', 'dev', 'data', 'marketing', 'media', 'research'] as const
const SKILL_PAGE = 48

/**
 * One page of a category, or a whole search (`words`, at most 200): one request. A search read page by page would mix two
 * answers when it changes in between, and a skill would be listed twice or not at all. Read whatever the
 * link says: offline is said here, and read again when the link is back. The first page of a category outlives a restart.
 * Fresh for an hour: the ranking changes once a day, and coming back reads every page scrolled to again.
 */
const skillPage = replica({
  name: 'skillMarketPage', scope: 'account', networkMode: 'always', fresh: 60 * 60_000,
  keep: (_server: string, _category: string, words: string) => words ? 60_000 : Infinity,
  persist: { maxBytes: 24_576, maxEntries: SKILL_CATEGORIES.length, of: (_server, _category, words, page) => !words && page === 0 },
  read: (_owner: string, server: string, category: string, words: string, page: number): Promise<Page> =>
    words ? ask<{ items: MarketSkill[] }>({ op: 'search', q: words, limit: '200' }, server).then(({ items }) => ({ items, total: items.length }))
      : ask<Page>({ op: 'list', category, offset: String(page * SKILL_PAGE), limit: String(SKILL_PAGE) }, server),
})
export const marketSkillDetail = replica({
  name: 'skillMarketDetail', scope: 'device', fresh: 10 * 60_000,
  // A skill's page opened before is drawn at once and offline. Most are under 10 kB, long SKILL.md files about 40 kB.
  persist: { maxBytes: 65_536, maxEntries: 16 },
  read: (_owner: string, id: string): Promise<MarketSkillDetail> => ask<MarketSkillDetail>({ op: 'skill', id }),
})

export const skillPlace = new MarketPlace()

/** What a catalog read failed with. */
export const failureText = (error: unknown, translate: SessionTranslate) =>
  translate(error instanceof SkillMarketError && error.kind === 'busy' ? 'skillMarket.busy' : 'skillMarket.offline')

/** The skill market where `skillPlace` is, and how many each category holds. */
export function useSkillMarket(translate: SessionTranslate): { listing: MarketListing<MarketSkill>; counts?: Record<string, number> } {
  const { category, query } = skillPlace
  const server = getSupabaseUrl()
  // The function searches from two letters on; every keystroke would be a request to the shared budget.
  const typed = query.trim().toLowerCase(), paused = useDebounce(typed, 250)
  const words = typed.length < 2 || paused.length < 2 ? '' : paused
  const key = words ? `search:${words}` : category
  // From one entry, so no category that fails and no search changes the numbers.
  const counts = valueOf(useReplica(skillPage, [server, 'all', '', 0]))?.counts
  const pageArgs = (page: number): [string, string, string, number] => [server, words ? 'all' : category, words, page]
  const n = skillPlace.pagesOf(key)
  const first = useReplica(skillPage, pageArgs(0))
  const later = useReplicas(skillPage, words ? [] : Array.from({ length: n - 1 }, (_, index) => pageArgs(index + 1)))
  // What was listed stays until the next list is here; one that cannot be read is said in its place, ❌ over other rows.
  const shown = useRef<{ words: string; rows: MarketSkill[] } | null>(null)
  const failed = [first, ...later].filter(refreshFailure)
  const failure = failed.length ? { text: failureText(refreshFailure(failed[0]!), translate), retry: () => { for (const page of failed) void retryOf(page)?.() } } : null
  if (first.state !== 'value') {
    if (first.state === 'error') shown.current = null
    return { listing: { key, words: '', rows: null, ...shown.current, ready: false, failure, rest: null }, counts }
  }
  const items = new Map<string, MarketSkill>()
  let last: Page | null = first.value
  for (const page of [first, ...later]) {
    last = valueOf(page) ?? null
    if (!last) break
    // The ranking may have moved between two pages: a skill on both is shown once.
    for (const skill of last.items) if (!items.has(skill.id)) items.set(skill.id, skill)
  }
  const rows = [...items.values()].slice(0, n * SKILL_PAGE)
  shown.current = { words, rows }
  const rest = !last ? 'loading' : last.items.length && n * SKILL_PAGE < first.value.total ? 'more' : null
  return { listing: { key, words, rows, ready: true, failure, rest }, counts }
}

/** Each publisher's avatar address as the market said it: a face drawn from the source alone is the same picture. */
const avatars = new Map<string, string>()
/**
 * The publisher's picture: GitHub's avatar of the repository's owner (a monogram stands in when it does not load). By the
 * avatar's own address where the market gave it, which a phone may read and keep; else by the owner's name, which
 * redirects there.
 */
export function skillFace(source: string, avatar?: string): string {
  const owner = source.split('/')[0]!
  if (avatar) avatars.set(owner, avatar)
  return avatars.get(owner) ?? `https://github.com/${encodeURIComponent(owner)}.png?size=96`
}

/** A check that counts against a skill: failed, or high or critical risk. */
const isHighRisk = (audit: SkillAudit) => audit.status === 'fail' || audit.riskLevel === 'HIGH' || audit.riskLevel === 'CRITICAL'
/** The checks that rate it high risk: two or more (of up to five) stop an install until the person insists. */
export const highRisk = (detail: MarketSkillDetail) => (detail.audits ?? []).filter(isHighRisk).map((audit) => audit.provider)
export const blocksInstall = (detail: MarketSkillDetail) => highRisk(detail).length >= 2
/** "4/5": checks that did not rate it high risk, of those that checked it; null when none did or they cannot be read. */
export const checksPassed = (detail: MarketSkillDetail) => detail.audits?.length ? `${detail.audits.length - highRisk(detail).length}/${detail.audits.length}` : null

/**
 * Whether a computer's library has this skill: `same` = installed from this market entry; `other` = another market skill
 * of the same name (installing replaces it); `taken` = a skill of the same name from elsewhere (never replaced).
 */
export function installedAs(library: readonly LibrarySkill[] | undefined, skill: Pick<MarketSkill, 'id' | 'name'>): 'same' | 'other' | 'taken' | null {
  const named = library?.filter((one) => one.source.kind === 'market' ? one.source.id === skill.id || one.name === skill.name : one.name === skill.name) ?? []
  if (named.some((one) => one.source.kind === 'market' && one.source.id === skill.id)) return 'same'
  if (named.some((one) => one.source.kind !== 'market')) return 'taken'
  return named.length ? 'other' : null
}

/** The library row installed from this market entry, if any. */
export const installedRow = (library: readonly LibrarySkill[] | undefined, id: string) =>
  library?.find((one) => one.source.kind === 'market' && one.source.id === id)

/** What a failed install says: the kind leads the message (`skill-market:<kind>:`) across device RPC. */
export function installFailure(error: unknown): 'missing' | 'offline' | 'too_large' | 'name_taken' {
  const kind = /skill-market:(missing|offline|too_large|name_taken)/.exec(String((error as Error)?.message ?? error))?.[1]
  return (kind as 'missing' | 'too_large' | 'name_taken' | undefined) ?? 'offline'
}

/** The computer a skill was last installed on from the phone: its 「已安装」 opens on it. */
export const lastSkillComputer = { deviceId: '' }

/** Install on one computer (`hostKey` of its library host), then read its library again so every list shows it. */
export async function installMarketSkill(hostKey: string, detail: MarketSkillDetail, replace = false): Promise<void> {
  try {
    await libraryHostOf(hostKey).skillLibrary.installFromMarket(detail.id, detail.commit, replace)
  } finally {
    await librarySkills.refresh(hostKey)
  }
}

/** Remove a skill from one computer's library, then read it again. */
export async function removeLibrarySkill(hostKey: string, row: LibrarySkill): Promise<void> {
  try {
    await libraryHostOf(hostKey).skillLibrary.remove(row.id)
  } finally {
    await librarySkills.refresh(hostKey)
  }
}
