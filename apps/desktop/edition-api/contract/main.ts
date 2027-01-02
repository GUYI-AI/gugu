import type { RuntimeAuth } from '@gugu/core'
import type { CatalogTool } from '../../electron/mcp/gugu-catalog-tools'

/**
 * What the product asks of an edition in the Electron main process. No `electron` import may be reachable from the
 * main entry: processes without a window load it. Window wiring is the `window` entry (contract/window.ts).
 */
export type AgentPolicy = { accountId: string; sandbox: boolean; network?: 'ask'|'deny'|'allow'; commandRules?: import('../lib/commandRules').CommandRule[]; beforeCommand?: boolean; afterCommand?: boolean; deniedPrograms: string[]; deniedFolders?: string[]; writableMounts?: string[]; skillSources?: string[] | null; integrations: string[] | null }
export interface MainEdition {
  /** Absent: starts follow no rules. */
  readonly agentPolicy?: EditionAgentPolicy
  /** Whether this account's organization lets this computer's location be read. Throws when that cannot be told. */
  readonly locationAllowed?: (auth: RuntimeAuth) => Promise<boolean>
  /** Which edition this is, for diagnostics only. ❌ Do not branch on it. */
  readonly id: string
  readonly funding: EditionFunding
  readonly tools: EditionTools
  /** Obtain a fixed archive as the signed-in user after checking its current audience. */
  readonly readShelfPackage?: (token: string, listing: string) => Promise<{
    team: string; name: string; app: string; version: string; archive: string; digest: string; preinstall: boolean
  }>
  /** What this account may take from the market, asked when something new is about to go in. Absent: everything. */
  readonly marketAccess?: (token: string) => Promise<{
    /** New items from the market. What is installed already keeps its updates. */
    readonly install: boolean
    /** The Apps gugu puts on a new computer by itself. */
    readonly firstRun: boolean
  }>
  /** Optional restricted host protocol. Its installation must separately advertise managed_host. */
  readonly managedHost?: { readonly schema: string; readonly memberCapability: string }
  /** Absent: this edition's Agents say nothing about what they are busy with. */
  readonly statusLines?: EditionStatusLines
}

/**
 * What an organization lets the Agents of its accounts do. A start takes what this computer holds and asks nothing; the
 * edition keeps that current apart from any start.
 */
export interface EditionAgentPolicy {
  /** The rules a start follows now. Throws, in words for the person, when this account's were never read here. */
  current(): AgentPolicy | undefined
  /** Keeps them for whoever is signed in. Called as the process starts and each time the device lease is renewed. */
  follow(account: EditionAccount): void
}

/** The signed-in account, as a process that hosts sessions gives it to its edition. */
export interface EditionAccount {
  /**
   * Who is signed in, known without waiting; null: nobody. Its token may have run out, so ask nothing with it: what it
   * says of the account has not.
   */
  signedIn(): RuntimeAuth | null
  /** The sign-in to ask the server with. Waits for a renewal; null: nobody. Rejects when that cannot be told now. */
  auth(): Promise<RuntimeAuth | null>
  /**
   * Hears one event of a private topic until the returned stop is called. `joined` each time the channel stands, since
   * what was said while it did not is lost; `lost` when it stops standing.
   */
  listen(topic: string, event: string, on: { heard(): void; joined(): void; lost(): void }): () => void
}

/** A line per Agent saying what it is doing, written when somebody looks and kept where they can read it. */
export interface EditionStatusLines {
  /** A cheap hint from the session's token: false means this account's Agents get no line, so nothing is listened for. */
  wanted(accessToken: string): boolean
  /** The event on the owner's own topic (`gugu:user:<id>:events`) that says lines are asked for. */
  readonly event: string
  /** Re-evaluate subscriptions when a previously granted window ends. */
  onAccessChange?(follow: () => void): void
  /** Of these Agents of this account, which all run here: those whose line is asked for. Each ask is handed out once. */
  take(input: {
    supabaseUrl: string
    anonKey: string
    auth: RuntimeAuth
    agentUserIds: readonly string[]
    signal: AbortSignal
  }): Promise<string[]>
  /** Stores the line saying what one of this account's own Agents is doing; '' removes the stored one. */
  publish(input: {
    supabaseUrl: string
    anonKey: string
    auth: RuntimeAuth
    agentUserId: string
    line: string
    signal: AbortSignal
  }): Promise<void>
}

/** Read-only catalog tools an edition adds for an Agent session. */
export interface EditionTools {
  /** A cheap hint from the session's token: false means this account is never offered them, so nothing else is read. */
  offeredTo(accessToken: string): boolean
  /** Whether `name` is one of these tools: it is answered here or nowhere. */
  owns(name: string): boolean
  list(session: ToolSession, name?: string): Promise<CatalogTool[]>
}

export interface ToolSession {
  supabaseUrl: string
  anonKey: string
  /** Verifies the active owned Agent and its bound login on the host, not a caller-supplied identity. */
  getAuth(signal: AbortSignal): Promise<RuntimeAuth | null>
  signal: AbortSignal
}

/** Opaque to the product: what keeps a ticket billed to the same payer. Stored with the ticket and handed back. */
export type TicketPayer = object

/** Who a task is billed to, as recorded on disk. An edition may record further fields of its own. */
export interface TaskPayer {
  version: 1
  taskId: string
  actorUserId: string
  kind: string
  [field: string]: unknown
}

export interface TaskPayerStore {
  read(taskId: string): Promise<TaskPayer | null>
  /** Records the payer once; refuses a task already recorded for someone else. */
  reserve(payer: TaskPayer): Promise<TaskPayer>
  update(taskId: string, next: (existing: TaskPayer | null) => TaskPayer): Promise<void>
}

export interface ClaimInput {
  auth: RuntimeAuth
  /** The payer of the ticket being replaced, when this issue replaces one. */
  prior: TicketPayer | undefined
  keepFromAccessSessionId: string | null
  sessionId: string | undefined
  /** The issue request as the person paying would send it. */
  request: Record<string, unknown>
  slot: { agentUserId: string; engineId: string; modelId: string; protocol: string; providerSessionId: string | null }
  payers: TaskPayerStore
  fetch: (url: string, init: RequestInit) => Promise<Response>
  home: string
}

/** A ticket someone other than the person will pay for, from before the request to the check of its answer. */
export interface FundingClaim {
  taskId: string
  /** Recorded as the task's payer before the request leaves. */
  payer: TaskPayer
  request: Record<string, unknown>
  /** The service refused the request with this code. */
  refused(code: string | undefined): Promise<void>
  /** Checks what the service billed; throws to have the ticket revoked. */
  accept(payload: Record<string, unknown>): Promise<TicketPayer>
  /** The ticket was issued and read back whole. */
  settled(): Promise<void>
}

export interface EditionFunding {
  /** What a ledger entry or relay route recorded; undefined when the person pays. Reads older field names too. */
  stored(record: object | null | undefined): TicketPayer | undefined
  /** Null when the person pays; throws when this account may not have a ticket here. */
  claim(input: ClaimInput): Promise<FundingClaim | null>
  /** Before a ticket call on a recorded ticket. */
  assertActor(auth: RuntimeAuth, payer: TicketPayer | undefined): void
  /** Before using a ticket: the login session that authorized it must still be the live one. */
  assertSession(auth: RuntimeAuth, payer: TicketPayer | undefined): void
  /** Throws when `auth` may not renew; returns the check the renewal answer must pass. */
  renewal(auth: RuntimeAuth, payer: TicketPayer | undefined): (payload: Record<string, unknown>) => void
  /** Asks the service whether this payer may still spend; throws when not. */
  verify(auth: RuntimeAuth, payer: TicketPayer, fetch: (url: string, init: RequestInit) => Promise<Response>,
    within: <T>(work: Promise<T>) => Promise<T>): Promise<void>
  /**
   * A refusal because the payer's allowance ran out, or null for any other failure. `message()` says it has run out;
   * `message('this-request')` is for a request refused on its price, where what is left may just not cover it.
   */
  stop(error: unknown): {
    reason: 'team-monthly-cap-reached' | 'team-credits-exhausted'
    reasonCode: string
    message(refused?: 'this-request'): string
  } | null
  /** What the relay answers the harness when a ticket with a payer is refused. */
  refusal(error: unknown): { code: string; reason_code?: string; message: string }
}
