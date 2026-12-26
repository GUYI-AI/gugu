import type { GuguCatalogReason } from '@gugu/session-core/session-record/contract'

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
