import type { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'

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
}

/**
 * Every edition's `shared.ts` also exports `wrapDataClient`, applied to every data client so the edition can route what
 * its accounts may not send directly. A function of its own, not a member of the object above: the release contract
 * gate reads a data client's schema through a wrapper only when it can follow the call to the function's source.
 */
export type WrapDataClient = <T extends DataClient>(client: T, accessToken: () => Promise<string | null>, fetcher: typeof fetch) => T

/**
 * Which Apps the signed-in account may not use, besides the person's own switches: those in `apps`, by id, and every
 * other one when `all` says so (the account's answer is not known yet). Never applies to an App gugu ships.
 */
export interface AppRefusals {
  all: AppWithheld | null
  apps: Readonly<Record<string, AppWithheld>>
}

/** Why an account may not use an App: a short label for a list, a sentence for whoever tried. */
export interface AppWithheld {
  label: string
  message: string
}

export interface AppPolicy {
  refusals(): AppRefusals
  /** `listener` runs when the answer changed; returns the stop. */
  subscribe(listener: () => void): () => void
  /** Ask again now: the person has just changed the answer here. */
  refresh(): Promise<void>
}
