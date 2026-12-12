import type { SupportedLocale } from '@gugu/session-shared/format'
import { subscribePrivateUserEventBus, unsubscribePrivateUserEventBus } from './realtimeChannel'
import { replica } from './replica'
import { dataClient } from './supabase'

/**
 * @@@experts — reusable system prompts an agent can carry (gugu-supabase identity.experts). The market's are the
 * platform's (no owner, a slug the avatar is drawn from); the account's own are saved by its agents (expert_save). A team
 * is the platform's only: a lead expert plus members. The body is not read here: it reaches the agent through its session
 * context, never the page. A platform expert's texts come in each UI language it has (`localized`); `localizedCatalog` puts the
 * reader's in place of the row's own.
 */
export type ExpertCategory = 'product_design' | 'engineering' | 'data_ai' | 'marketing_growth' | 'content' | 'sales'
  | 'operations_hr' | 'finance' | 'legal_compliance' | 'education' | 'game_dev' | 'consulting'

export const EXPERT_CATEGORIES: readonly ExpertCategory[] = ['product_design', 'engineering', 'data_ai', 'marketing_growth',
  'content', 'sales', 'operations_hr', 'finance', 'legal_compliance', 'education', 'game_dev', 'consulting']

export type Expert = {
  id: string
  slug: string | null
  kind: 'expert' | 'team'
  name: string
  profession: string
  category: ExpertCategory
  description: string
  tags: string[]
  quickPrompts: string[]
  /** How it works, in a line or two: the market's own; an account's own expert has none. */
  summary: string | null
  /** Its picture (a public URL), set when its agent saved it; null: drawn (the market's from its slug). */
  avatar: string | null
  teamLeadId: string | null
  teamMemberIds: string[]
  /** The account's own (saved by its agents), not the market's. */
  mine: boolean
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
  id: string; slug: string | null; kind: 'expert' | 'team'; name: string; profession: string; category: ExpertCategory
  description: string; tags: string[]; quick_prompts: string[]; summary: string | null; avatar: string | null; team_lead_id: string | null; team_member_ids: string[] | null
  owner_user_id: string | null
  localized: Partial<Record<SupportedLocale, { name: string; profession: string; description: string; tags: string[]; quick_prompts: string[]; summary: string | null }>>
}

export const expertCatalog = replica({
  // .v3: an expert gained `avatar` (.v2: `localized`); an older build's kept catalog has neither.
  name: 'expertCatalog.v3',
  scope: 'account',
  networkRead: async ({ signal }): Promise<ExpertCatalog> => {
    const [experts, uses] = await Promise.all([
      dataClient.schema('identity').from('experts')
        .select('id,slug,kind,name,profession,category,description,tags,quick_prompts,summary,avatar,team_lead_id,team_member_ids,owner_user_id,localized')
        .order('sort_order').order('created_at').abortSignal(signal),
      dataClient.schema('identity').from('expert_uses').select('expert_id,used_at').abortSignal(signal),
    ])
    if (experts.error) throw experts.error
    if (uses.error) throw uses.error
    const list = (experts.data as ExpertRow[]).map((row): Expert => ({
      id: row.id, slug: row.slug, kind: row.kind, name: row.name, profession: row.profession, category: row.category,
      description: row.description, tags: row.tags, quickPrompts: row.quick_prompts, summary: row.summary, avatar: row.avatar, teamLeadId: row.team_lead_id,
      teamMemberIds: row.team_member_ids ?? [], mine: row.owner_user_id !== null,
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
  // uses of them (any writer: its agents on any machine, the market) sends `expert_changed` to the account's bus; the
  // catalog is read again on it, on a bus resubscription (a hint may have been missed) and on focus.
  fresh: Infinity,
  refreshOnFocus: true,
  persist: { maxBytes: 256 * 1024, maxEntries: 1 },
  watch: {
    start: (owner) => {
      let resumed = false
      const onSubscribed = () => { if (resumed) void expertCatalog.refresh(); resumed = true }
      const handle = subscribePrivateUserEventBus(owner, 'expert_changed', () => { void expertCatalog.refresh() }, { onSubscribed })
      return () => unsubscribePrivateUserEventBus(handle)
    },
  },
})

/** The catalog as a reader in `locale` sees it: each expert's texts in that language where it has them, else its own. */
export function localizedCatalog(catalog: ExpertCatalog, locale: SupportedLocale): ExpertCatalog {
  const experts = catalog.experts.map((expert) => {
    const texts = expert.localized[locale]
    return texts ? { ...expert, ...texts } : expert
  })
  return { ...catalog, experts, byId: Object.fromEntries(experts.map((expert) => [expert.id, expert])) }
}

/** Installed, as the market says it: used, or the account's own. */
export function isInstalled(catalog: ExpertCatalog, expert: Expert): boolean {
  return expert.mine || Object.hasOwn(catalog.usedAt, expert.id)
}

/** What the search box matches: name, profession, category, description, tags, and a team's members by name and profession. */
export function expertMatches(catalog: ExpertCatalog, expert: Expert, query: string, categoryLabel: (category: ExpertCategory) => string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const members = expert.kind === 'team'
    ? [expert.teamLeadId, ...expert.teamMemberIds].flatMap((id) => {
      const member = id ? catalog.byId[id] : undefined
      return member ? [member.name, member.profession] : []
    })
    : []
  const hay = [expert.name, expert.profession, categoryLabel(expert.category), expert.description, ...expert.tags, ...members]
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
