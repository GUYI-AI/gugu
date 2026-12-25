import type { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import type { GuguCatalogReason } from '@gugu/session-core/session-record/contract'

export type DataClient = ReturnType<typeof createGuguSupabaseClient>

/** What an edition answers in any process: no React, no Node, safe to read from low-level modules. */
export interface SharedEdition {
  /** Session-page messages this edition words its own way, by language: message key → text. */
  sessionCopy: Readonly<Record<'zh-CN' | 'en-US', Readonly<Record<string, string>>>>
  /** The account kind carried by trusted Auth app_metadata: a compatibility hint, never an authority. */
  accountKind(metadata: Record<string, unknown> | undefined): string
  /** Routing hint read from an access token. The server still authorizes every call. `unknown` fails closed. */
  accountTokenKind(accessToken: string): 'personal' | 'managed' | 'unknown'
  /** A link this edition takes as an authentication input; it must never reach extension navigation or logs. */
  isAccountLink(link: string): boolean
  /** The reason this client words for the `reason_code` a refused spend carries; null for a word the edition does not know. */
  creditStop?(reasonCode: string): GuguCatalogReason | null
}

/**
 * Every edition's `shared.ts` also exports `wrapDataClient`, applied to every data client so the edition can route what
 * its accounts may not send directly. A function of its own, not a member of the object above: the release contract
 * gate reads a data client's schema through a wrapper only when it can follow the call to the function's source.
 */
export type WrapDataClient = <T extends DataClient>(client: T, accessToken: () => Promise<string | null>, fetcher: typeof fetch) => T
