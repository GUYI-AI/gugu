import type { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'

type DataClient = ReturnType<typeof createGuguSupabaseClient>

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
  /** Applied to every data client, so the edition can route what its accounts may not send directly. */
  wrapDataClient<T extends DataClient>(client: T, accessToken: () => Promise<string | null>, fetcher: typeof fetch): T
}
