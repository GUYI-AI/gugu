// #skill-market The skill market's data (Skills → Market, desktop and phone): the catalog from the official
// `skill-market` function (gugu-cloud: skills.sh and GitHub behind one shared cache), and the install state of each
// skill on each computer (its skill library, `skillLibrary.installFromMarket` on that computer).
import { useEffect, useRef, useState } from 'react'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { replica, useReplica, useReplicas, type Reading } from '@/lib/replica'
import { libraryHostOf } from '@renderer/features/library/library-host'
import type { LibrarySkill } from '@shared/skill-library'
import { librarySkills } from '@renderer/features/apps/installed/use-skill-library'

/** A catalog row: skills.sh's id is `<owner>/<repo>/<skill>`, `source` the GitHub repository. */
export type MarketSkill = { id: string; source: string; skill: string; name: string; installs: number; official: boolean }
/** One check skills.sh shows (Gen Agent Trust Hub, Socket, Snyk, Runlayer, ZeroLeaks). */
export type SkillAudit = { provider: string; status: string; riskLevel: string | null; summary: string }
/** A skill's page: the folder at the repository's current commit; `audits` null = the checks could not be read now. */
export type MarketSkillDetail = MarketSkill & {
  installs: number | null; description: string; commit: string; dir: string; updatedAt: string | null; skillMd: string
  audits: SkillAudit[] | null; siblings: MarketSkill[]
}
type Page = { items: MarketSkill[]; total: number }

/** Why the market answered nothing: `busy` (the shared budget for this minute is spent), `missing`, the rest `offline`. */
export class SkillMarketError extends Error {
  constructor(readonly kind: 'busy' | 'missing' | 'offline') { super(`skill-market:${kind}`) }
}

async function ask<T>(params: Record<string, string>): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${getSupabaseUrl().replace(/\/$/, '')}/functions/v1/skill-market?${new URLSearchParams(params)}`)
  } catch {
    throw new SkillMarketError('offline')
  }
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null
  if (response.ok && body) return body
  throw new SkillMarketError(body?.error === 'busy' ? 'busy' : body?.error === 'missing' ? 'missing' : 'offline')
}

/** The categories the function cuts the ranking into (gugu-cloud `CATEGORIES`, and skills.sh's own official flag). */
export const SKILL_CATEGORIES = ['all', 'official', 'office', 'writing', 'design', 'dev', 'data', 'marketing', 'media', 'research'] as const
export type SkillCategory = (typeof SKILL_CATEGORIES)[number]
export const SKILL_PAGE = 48

/** One page of a category's ranking, one request; the function hands at most 60 a request. */
const marketList = replica({
  name: 'skillMarketList', scope: 'device', fresh: 10 * 60_000,
  read: (_owner: string, category: string, page: number): Promise<Page> =>
    ask<Page>({ op: 'list', category, offset: String(page * SKILL_PAGE), limit: String(SKILL_PAGE) }),
})
const marketSearch = replica({
  name: 'skillMarketSearch', scope: 'device', fresh: 10 * 60_000, keep: 60_000,
  read: (_owner: string, query: string): Promise<Page> => ask<{ items: MarketSkill[] }>({ op: 'search', q: query }).then(({ items }) => ({ items, total: items.length })),
})
export const marketSkillDetail = replica({
  name: 'skillMarketDetail', scope: 'device', fresh: 10 * 60_000, keep: 5 * 60_000,
  read: (_owner: string, id: string): Promise<MarketSkillDetail> => ask<MarketSkillDetail>({ op: 'skill', id }),
})

/** What stands under a list with more to come: its next page can be asked for, is on its way, or failed (that reading). */
type Rest = 'more' | 'loading' | Extract<Reading<Page>, { state: 'error' }> | null

/**
 * The list for a category or a search typed (debounced: every keystroke would be a request to the shared budget). A
 * category's list is its pages read so far, and `more` asks for the next only once the last one is here: a page that
 * fails leaves what is shown, and is retried where it failed.
 */
export function useSkillCatalog(query: string, category: string): { reading: Reading<Page>; query: string; rest: Rest; more: () => void } {
  const [typed, setTyped] = useState(query.trim())
  useEffect(() => { const timer = setTimeout(() => setTyped(query.trim()), 250); return () => clearTimeout(timer) }, [query])
  const [pages, setPages] = useState({ category, n: 1 })
  const n = pages.category === category ? pages.n : 1
  const searching = typed.length >= 2
  const first = useReplica(marketList, searching ? null : [category, 0], { keepPrevious: true })
  const later = useReplicas(marketList, searching ? [] : Array.from({ length: n - 1 }, (_, index) => [category, index + 1] as [string, number]))
  const search = useReplica(marketSearch, searching ? [typed.toLowerCase()] : null, { keepPrevious: true })
  const more = () => setPages({ category, n: n + 1 })
  if (searching) return { reading: search, query: typed, rest: null, more }
  // Another category's list stands in until this one's first page is here.
  if (first.state !== 'value' || first.previous) return { reading: first, query: '', rest: null, more }
  const items = new Map(first.value.items.map((skill) => [skill.id, skill]))
  let rest: Rest = null
  let last = first.value
  for (const page of later) {
    if (page.state !== 'value') { rest = page.state === 'error' ? page : 'loading'; break }
    last = page.value
    // The ranking may have moved between two pages: a skill on both is shown once.
    for (const skill of last.items) if (!items.has(skill.id)) items.set(skill.id, skill)
  }
  if (!rest && last.items.length && n * SKILL_PAGE < first.value.total) rest = 'more'
  return { reading: { ...first, value: { items: [...items.values()], total: first.value.total } }, query: '', rest, more }
}

/** Load the next page when the sentinel scrolls into view. */
export function useMoreOnScroll(more: () => void, active: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element || !active) return
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) more() }, { rootMargin: '120px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [more, active])
  return ref
}

/** The publisher's picture: GitHub's avatar of the repository's owner (a monogram stands in when it does not load). */
export const skillFace = (source: string) => `https://github.com/${encodeURIComponent(source.split('/')[0]!)}.png?size=96`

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
