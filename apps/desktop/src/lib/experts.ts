import type { SupportedLocale } from '@gugu/session-shared/format'
import type { MarketExpert } from '../session/shared/extensions/market-experts'
import { listenAccount } from './connection'
import { replica } from './replica'
import { dataClient } from './supabase'

/**
 * @@@experts — reusable system prompts an agent can carry. An account's experts are its rows in gugu-backend
 * identity.experts: those its agents saved (expert_save), and its copies of the market's (`marketId`), each of the version
 * it was installed at. The market itself is files on the download site (`MarketExpert`, market-experts.ts);
 * `withMarket` puts the two together. The body is not here: it reaches the agent through its session context, and the
 * market's page reads it when asked for (`expertText`). `localizedCatalog` puts the reader's language in place of the row's own.
 */
export type ExpertCategory = 'product_design' | 'engineering' | 'data_ai' | 'marketing_growth' | 'content' | 'sales'
  | 'operations_hr' | 'finance' | 'legal_compliance' | 'education' | 'game_dev' | 'consulting'

export type Expert = {
  id: string
  kind: 'expert' | 'team'
  name: string
  profession: string
  category: ExpertCategory
  description: string
  tags: string[]
  quickPrompts: string[]
  /** How it works, in a line or two: the market's have it, an account's own has none. */
  summary: string | null
  /** Its picture (a public URL); null: the default face. */
  avatar: string | null
  teamLeadId: string | null
  teamMemberIds: string[]
  /** The account's own (saved by its agents), not the market's. */
  mine: boolean
  /** The market's expert this is, and the version the account has of it; null: the account's own, or not installed. */
  marketId: string | null
  installedVersion: string | null
  /** What the market says of it now; null for the account's own, and for one no longer there. */
  market: MarketExpert | null
  /** The texts above in other UI languages, by locale: the market's experts have them, an account's own has none. */
  localized: Readonly<Partial<Record<SupportedLocale, ExpertTexts>>>
}

/** What a person reads of an expert, the part that has a text per UI language. */
type ExpertTexts = Pick<Expert, 'name' | 'profession' | 'description' | 'tags' | 'quickPrompts' | 'summary'>

export type ExpertCatalog = {
  experts: Expert[]
  // Plain records, not Maps: the catalog is kept across restarts as JSON.
  byId: Readonly<Record<string, Expert>>
  /** When the account last used each expert or team (picked it for a new agent). */
  usedAt: Readonly<Record<string, string>>
}

type ExpertRow = {
  id: string; kind: 'expert' | 'team'; name: string; profession: string; category: ExpertCategory
  description: string; tags: string[]; quick_prompts: string[]; summary: string | null; avatar: string | null; team_lead_id: string | null; team_member_ids: string[] | null
  market_id: string | null; market_version: string | null
  localized: Partial<Record<SupportedLocale, { name: string; profession: string; description: string; tags: string[]; quick_prompts: string[]; summary: string | null }>>
}

export const expertCatalog = replica({
  // .v4: an expert gained its market id and version (.v3: `avatar`, .v2: `localized`); an older build's kept catalog has none.
  name: 'expertCatalog.v4',
  scope: 'account',
  networkRead: async ({ signal }): Promise<ExpertCatalog> => {
    const [experts, uses] = await Promise.all([
      dataClient.schema('identity').from('experts')
        .select('id,kind,name,profession,category,description,tags,quick_prompts,summary,avatar,team_lead_id,team_member_ids,market_id,market_version,localized')
        // The account's own list. The platform's presets, from before the market, stay in the table for released clients
        // and for the agents carrying them; an expert taken out of the list stays for its agents too.
        .not('owner_user_id', 'is', null).is('retired_at', null)
        .order('sort_order').order('created_at').abortSignal(signal),
      dataClient.schema('identity').from('expert_uses').select('expert_id,used_at').abortSignal(signal),
    ])
    if (experts.error) throw experts.error
    if (uses.error) throw uses.error
    const list = (experts.data as ExpertRow[]).map((row): Expert => ({
      id: row.id, kind: row.kind, name: row.name, profession: row.profession, category: row.category,
      description: row.description, tags: row.tags, quickPrompts: row.quick_prompts, summary: row.summary, avatar: row.avatar, teamLeadId: row.team_lead_id,
      teamMemberIds: row.team_member_ids ?? [], mine: row.market_id === null,
      marketId: row.market_id, installedVersion: row.market_version, market: null,
      localized: Object.fromEntries(Object.entries(row.localized).map(([locale, texts]) => [locale, {
        name: texts.name, profession: texts.profession, description: texts.description, tags: texts.tags,
        quickPrompts: texts.quick_prompts, summary: texts.summary,
      }])),
    }))
    return {
      experts: list,
      byId: Object.fromEntries(list.map((expert) => [expert.id, expert])),
      usedAt: Object.fromEntries((uses.data as { expert_id: string; used_at: string }[]).map((use) => [use.expert_id, use.used_at])),
    }
  },
  // @@@client-state-model, signal tier: experts write no account revision. Every write to the account's experts or its
  // uses of them (any writer: its agents on any machine, the market) sends `expert_changed` to the account's channel; the
  // catalog is read again on it.
  fresh: Infinity,
  toldBy: 'events',
  persist: { maxBytes: 256 * 1024, maxEntries: 1 },
  watch: {
    start: owner => listenAccount(owner, 'expert_changed', () => { void expertCatalog.refresh() }),
  },
})

/** The catalog as a reader in `locale` sees it: each expert's texts in that language where it has them, else its own. */
export function localizedCatalog(catalog: ExpertCatalog, locale: SupportedLocale): ExpertCatalog {
  const experts = catalog.experts.map((expert) => {
    const texts = expert.localized[locale]
    return texts ? { ...expert, ...texts } : expert
  })
  const byOwnId = new Map(experts.map((expert) => [expert.id, expert]))
  return { ...catalog, experts, byId: Object.fromEntries(Object.entries(catalog.byId).map(([id, expert]) => [id, byOwnId.get(expert.id)!])) }
}

/** `market:<id>`: a market expert the account has no copy of. The same address keeps finding it once it has. */
export const marketExpertId = (marketId: string) => `market:${marketId}`

/**
 * The account's experts and the market's as one catalog: the account's own first, then the market's in its order, then
 * installed ones the market no longer has. One in the market reads as the market has it now, installed or not.
 */
export function withMarket(catalog: ExpertCatalog, market: readonly MarketExpert[]): ExpertCatalog {
  const copies = new Map(catalog.experts.flatMap((expert) => expert.marketId ? [[expert.marketId, expert] as const] : []))
  const offered = market.map((entry): Expert => {
    const copy = copies.get(entry.id)
    return {
      id: copy?.id ?? marketExpertId(entry.id), kind: 'expert', name: entry.name, profession: entry.profession,
      category: entry.category as ExpertCategory, description: entry.description, tags: entry.tags, quickPrompts: entry.quickPrompts,
      summary: entry.summary, avatar: entry.avatarUrl, teamLeadId: null, teamMemberIds: [], mine: false,
      marketId: entry.id, installedVersion: copy?.installedVersion ?? null, market: entry, localized: entry.localized,
    }
  })
  const ids = new Set(market.map((entry) => entry.id))
  const experts = [
    ...catalog.experts.filter((expert) => !expert.marketId), ...offered,
    ...catalog.experts.filter((expert) => expert.marketId && !ids.has(expert.marketId)),
  ]
  return {
    ...catalog, experts,
    byId: Object.fromEntries(experts.flatMap((expert) => [[expert.id, expert], ...(expert.marketId ? [[marketExpertId(expert.marketId), expert]] : [])])),
  }
}

/** In the account's list: its own, or a copy of the market's. */
export const isInstalled = (expert: Expert): boolean => expert.mine || expert.installedVersion !== null

/** The version the market has and the account's copy is not. Only a newer one is ever published, so any other is newer. */
export function expertUpdate(expert: Expert): string | null {
  return expert.installedVersion && expert.market && expert.market.version !== expert.installedVersion ? expert.market.version : null
}

/** What the search box matches: name, profession, author, category, description, tags, and a team's members by name and profession. */
export function expertMatches(catalog: ExpertCatalog, expert: Expert, query: string, categoryLabel: (category: ExpertCategory) => string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const members = expert.kind === 'team'
    ? [expert.teamLeadId, ...expert.teamMemberIds].flatMap((id) => {
      const member = id ? catalog.byId[id] : undefined
      return member ? [member.name, member.profession] : []
    })
    : []
  const hay = [expert.name, expert.profession, categoryLabel(expert.category), expert.description, expert.market?.author ?? '', ...expert.tags, ...members]
    .join(' ').toLowerCase()
  return words.every((word) => hay.includes(word))
}

/** Used ones first (most recent first), then the catalog's own order. */
export function usedFirst(catalog: ExpertCatalog, experts: readonly Expert[]): Expert[] {
  const order = new Map(experts.map((expert, index) => [expert.id, index]))
  return [...experts].sort((a, b) => {
    const ua = catalog.usedAt[a.id], ub = catalog.usedAt[b.id]
    if (ua && ub) return ub.localeCompare(ua)
    if (ua || ub) return ua ? -1 : 1
    return order.get(a.id)! - order.get(b.id)!
  })
}
