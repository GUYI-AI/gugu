import { Capacitor } from '@capacitor/core'
import { PERMANENT_AUTH_CODES } from './account/authFailureCodes'
import type { HumanAuthSession } from '@gugu/core'
import { accountEmail } from '@gugu/core/shared/accountEmail'
import { isAuthRetryableFetchError, type Session, type User } from '@supabase/supabase-js'
import { hydrateIdentityAuthUser } from './auth'
import { AccountKeptError } from './accountKeptError'
import { edition } from '@gugu/edition/shared'
import type { ListedPageSignIn } from '../../shared/account-process-mode'
import { setAccessTokenOwner } from './authBoundedFetch'
import { createClock, READ_STEPS_MS, requests } from './connection/clock'
import { link } from './connection/link'
import { refreshSessionOnce } from './account/refreshSessionOnce'
import { restoreAside } from './account/restoreAside'
import { abortAuthSessionBoundary, keepAuthSessionBoundary, resetAuthSessionBoundary } from './authSessionLoss'
import { publishRendererSession } from './sessionPublication'
import { refreshSshMachines } from './sshLinkChannel'
import { MAIN_AUTH_STORAGE_KEY, mainAuthSessionStorage, supabase } from './supabase'
import './account/phonePageSignIns'
import { phoneHostAuthAvailable, phoneHostGetSession, phoneHostRefreshSession, phoneHostRestoreSession, phoneHostSignOut, setPhoneHostAuthHandoffBarrier, forgetClosedPhoneHostSession } from './phoneHostAuth'
import { platform } from '../platform'
import { closedPhoneOwnerQuiesceEntry } from '../platform/mobileRuntimeRegistry'
import type { AuthUser } from '../store/auth'
import { ingestMessages } from './messageIngest'
import { clearMessageWindows } from './messageWindows'
import { rendererLogger } from './log'

import type { SessionCoordinatorStatus } from './sessionCoordinatorStatus'
import { onAnotherServer } from './account/pageSignInServer'
export type { SessionCoordinatorStatus } from './sessionCoordinatorStatus'
export type SessionCoordinatorSnapshot = { status: SessionCoordinatorStatus; session: Session | null; user: AuthUser | null; error: Error | null }
interface DecidedSignOut {
  /** Main decides the account's sign-out; throws when it cannot. Decided, `cleanupFailed` is the window's mirror still to clear. */
  commit(ownerId: string): Promise<{ cleanupFailed: string | null }>
  /** The server's revoke of this session, apart from the local sign-out. */
  revoke(session: Session): Promise<{ error: unknown }>
}
export interface SessionCoordinatorDeps {
  getSession: () => Promise<{ data: { session: Session | null }; error: unknown }>
  getUser: (accessToken: string) => Promise<{ data: { user: User | null }; error: unknown }>
  refreshSession: (session: { refresh_token: string }) => Promise<{ data: { session: Session | null }; error: unknown }>
  restoreSession: (session: { access_token: string; refresh_token: string }) => Promise<{ data: { session: Session | null }; error: unknown }>
  onAuthStateChange: (listener: (event: string, session: Session | null) => void) => { data: { subscription: { unsubscribe: () => void } } }
  prepareSignOut?: () => Promise<void>
  /** Accounts in their own processes (desktop): main decides a sign-out first (`commit`: false when it has none to decide). */
  decidedSignOut?: DecidedSignOut
  /**
   * Several accounts kept signed in (desktop account processes; the phone): `open` — the sign-in kept for another one,
   * null when none; `lost` — the server ended that sign-in, its row stays saying so; `list` — every account kept. The
   * phone also `forget`s one signed out (desktop: main does). `leave`: the one shown is about to be left for `next`;
   * false when it is not (desktop: tasks are running and the person would rather stay).
   */
  pageSignIns?: {
    /** The account the app was moved to this server to show (platform.arrivingPageSignIn), once. */
    arriving?: () => string | null
    open: (accountId: string) => Promise<{ access_token: string; refresh_token: string } | null>
    /** `restoreAside` takes a kept sign-in up without showing its account; `renewed` keeps what that renewed. */
    restoreAside: SessionCoordinatorDeps['restoreSession']
    renewed: (accountId: string, tokens: { access_token: string; refresh_token: string }) => Promise<void>
    list: () => Promise<ListedPageSignIn[]>
    lost: (accountId: string) => Promise<void>
    forget?: (accountId: string) => Promise<void>
    leave?: (shown: Session, next: Session, reviewed?: number | null) => Promise<boolean>
    /** Desktop and Android: whether this account's deletion has been confirmed and is not finished on this device. */
    deleting?: (accountId: string) => Promise<boolean>
  }
  signOut: () => Promise<{ error: unknown; signedOutSession?: Session }>
  hydrateUser: (user: User, signal: AbortSignal) => Promise<AuthUser | null>
  publishSession: (event: string, session: Session | null) => void
  writeMirror: (session: Session) => Promise<void>
  clearMirror: (reason: 'signed-out' | 'lost') => Promise<void>
  /** Reads the persisted session into getPersistedSessionState (native storage is async). Local only, no network. */
  loadPersistedSession: () => Promise<unknown>
  getPersistedSessionState: () => { bootCandidate: Session | null; warning: Error | null }
  commitPersistedSession: (session: Session, signal: AbortSignal) => Promise<void>
  clearPersistedSession: (session: Session, signal: AbortSignal, keepsLogin?: true) => Promise<void>
  clearClosedAccountCache?: (ownerId: string) => Promise<void>
  clearClosedOwnerMemory?: (ownerId: string) => void
  /** The link is up again (lib/connection): the sign-in may have expired meanwhile. */
  subscribeResume: (listener: () => void) => () => void
}

/** What fails on the network is retried on the clock every request has; the device's own storage on one of its own, whatever the link. */
const NETWORK_RETRIES = ['restore', 'validate', 'refresh', 'recovery'] as const
type RetryPurpose = typeof NETWORK_RETRIES[number] | 'terminal-storage' | 'mirror'
type Work = { generation: number; userId?: string; accessToken?: string; refreshToken?: string }
type TerminalPlan = { generation: number; session: Session | null; status: 'anonymous' | 'expired'; event: string }
const PROFILE_TIMEOUT_MS = 15_000
// @@@3916 「一次 auth 操作最多等多久」由**我们自己**命名并拥有。
//
// 此前这件事是被 supabase-js 的取锁超时(默认 5s)顺手决定的:启动时 getSession 等锁,靠那条超时
// 快速失败才走到 degrade、渲染出降级外壳。那个数字不是我们定的、不表达我们的意图、升级库就可能变
// —— 把它当成前提本身就是缺陷。有了这条显式预算之后:
//   · 超预算 → 我们自己 degrade(意图明确、可读、可测);
//   · 库那条取锁超时不再承重 ⇒ 取锁可以不设超时 ⇒ 那条会 reject 却无人 await 的 promise 根本不产生,
//     #3916 的未捕获异常随之消失。
// 也就是说:**每个持锁方都被我们自己的预算兜住,所以「取锁不设超时」是由构造保证安全的,不是靠运气。**
const AUTH_CALL_TIMEOUT_MS = 15_000

class AuthCallTimeoutError extends Error {
  override name = 'AuthCallTimeoutError'
  constructor(label: string, ms: number) { super(`${label} exceeded ${ms}ms`) }
}

/** 给一次 auth 面调用套上我们自己的预算。Promise.race 会同时订阅两边,所以两条都不会成为无人观察的 rejection。 */
function withAuthBudget<T>(label: string, work: Promise<T>, ms = AUTH_CALL_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AuthCallTimeoutError(label, ms)), ms)
  })
  return Promise.race([work, budget]).finally(() => { if (timer !== undefined) clearTimeout(timer) })
}
// @@@refresh-outside-sdk-margin (#6723) — auth-js(2.103.0 的 EXPIRY_MARGIN_MS)每次加载会话时,只要离到期
// 不足 90s 就自己刷新;这时 SDK 的 getSession / setSession 会和协调器的续期各发一次请求
// (第二次拿同一个旧 refresh token,服务端只当重放)。协调器因此必须在 SDK 这道边界**之前**续期:
// 它排程的那一刻,SDK 看到的会话永远还没进边界,刷新只由协调器发出(@@@one-refresh-request)。数据请求不经 SDK 会话,见 supabase.ts。
const AUTH_JS_EXPIRY_MARGIN_MS = 90_000
const REFRESH_EARLY_MS = AUTH_JS_EXPIRY_MARGIN_MS + 30_000

// 服务端不认这张通行证(签名章换了、被提前作废)。它不是「会话没了」—— 刷新凭证照样能换新证 ——
// 也不是「暂时失败」:拿同一张证重试永远不会好(#6338:换章后在线用户卡满一小时、重启也不好)。
function isRejectedAccessToken(value: unknown): boolean {
  if (!value || isAuthRetryableFetchError(value)) return false
  return (value as { code?: string }).code === 'bad_jwt'
}
function subjectOf(accessToken: string): string | null {
  try {
    const payload = accessToken.split('.')[1]
    if (!payload) return null
    const sub = (JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown }).sub
    return typeof sub === 'string' ? sub : null
  } catch {
    return null
  }
}
function errorOf(value: unknown, fallback: string): Error { return value instanceof Error ? value : new Error(fallback) }
function isPermanentAuthError(value: unknown): boolean {
  if (!value || isAuthRetryableFetchError(value)) return false
  const error = value as { code?: string; name?: string }
  return error.name === 'AuthSessionMissingError' || (typeof error.code === 'string' && PERMANENT_AUTH_CODES.has(error.code))
}
function userFromSession(session: Session): AuthUser {
  const user = session.user
  return { id: user.id, email: accountEmail(user.email), nickname: '', identityPending: true, accountKind: edition.accountKind(user.app_metadata) }
}
/** The same person: what was read about them carries over. */
function sameIdentity(current: SessionCoordinatorSnapshot, next: Session): boolean {
  return current.user?.id === next.user.id
}
function expired(session: Session): boolean { return (session.expires_at ?? Infinity) * 1_000 <= Date.now() }
function sessionWork(generation: number, session: Session): Work {
  return { generation, userId: session.user.id, accessToken: session.access_token, refreshToken: session.refresh_token }
}

export class SessionCoordinator {
  private snapshot: SessionCoordinatorSnapshot = { status: 'boot-restoring', session: null, user: null, error: null }
  private readonly listeners = new Set<() => void>()
  private readonly local = createClock(() => true)
  private subscription: { unsubscribe: () => void } | null = null
  private resumeUnsubscribe: (() => void) | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private readonly recoveredAccessTokens = new Set<string>()
  /**
   * Reads of who I am, numbered as they start: only the latest may land, fail or retry (an earlier one answering late
   * neither shows its answer nor settles the latest one's retry). Someone else signed in, or nobody, moves the number on.
   */
  private identityReads = 0
  /**
   * Fields of who I am saved here, numbered in order (`saves`). A read answers with what the server held when it fetched
   * each field: a field saved after that stays on top of its answer, one saved before is in it (a later edit elsewhere wins).
   */
  private saves = 0
  private savedFields: Array<{ save: number; fields: Partial<AuthUser> }> = []
  private refreshFlight: { accessToken: string; settled: Promise<void> } | null = null
  /** A session being stored before it is handed out (acceptSession); the last one started hands out the sign-in. */
  private accepting: Promise<void> | null = null
  private validationFlight: { kind: 'automatic' | 'automatic-with-trailing-foreground' | 'foreground'; work: Work; promise: Promise<void> } | null = null
  private recoveryFlight: Promise<void> | null = null
  /** The restore in flight; `accessToken` is the candidate it shows, once one is shown. Cleared with the generation. */
  private restoreFlight: { accessToken: string | null; settled: Promise<void> } | null = null
  private get restoring(): boolean { return this.restoreFlight !== null }
  private terminalFlight: Promise<boolean> | null = null
  private generationAbort = new AbortController()
  private generation = 0
  private logoutWork: Work | null = null
  /**
   * @@@one-sign-out - The sign-out under way, of the login it began for (`owner`), until that login is signed out here:
   * every entry that signs it out meanwhile joins it (logout), so a login has one sign-out decision. Once the window shows
   * no session it is over (setSnapshot; what finishes after it — the server's revoke, the mirror's clear — is no part of
   * it): a later login — another account, or the same one signed in again — has its own. While main decides it (`leaving`, commitSignOut) no work of the window's is
   * current (workIsCurrent): no session is accepted, from any entry, and nothing renews or lands.
   */
  private logoutFlight: { owner: string; done: Promise<{ success: boolean }> } | null = null
  private leaving = false
  /** @@@4395 本代已请求过登出;用来认领那条迟到的 SIGNED_OUT(见 logout / handleAuthChange)。 */
  private signOutRequested: Work | null = null
  private interactiveAttempt = 0
  /** Sign-ins and sign-outs the person started. A switch waits its turn, and one made after it was asked outranks it. */
  private choices = 0
  private switching: Promise<unknown> = Promise.resolve()
  /** The account shown whose sign-in the server ended, until it has been said (takeLostAccount): by the account shown
   *  in its place, or by the login page. */
  private lostAccount: string | null = null
  /** The account being taken as the page boots on the server it was moved to (arrive). */
  private arriving = false
  /** Why the window's mirror is cleared: decided where the sign-in ends, read when the queued clear runs. */
  private mirrorEnd: 'lost' | 'signed-out' = 'signed-out'
  private mirrorVersion = 0
  private mirrorTail: Promise<void> = Promise.resolve()
  private active = false
  private readonly authHandoffs = new Set<Promise<void>>()

  constructor(private readonly deps: SessionCoordinatorDeps) {}
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  getSnapshot = (): SessionCoordinatorSnapshot => this.snapshot
  captureAuthHandoff = (): Promise<unknown> => Promise.all([...this.authHandoffs])
  private beginAuthHandoff(): () => void {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    this.authHandoffs.add(pending)
    return () => { this.authHandoffs.delete(pending); finish() }
  }
  start(): () => void {
    if (this.active) return () => this.stop()
    this.active = true
    this.subscription = this.deps.onAuthStateChange((event, session) => {
      void this.handleAuthChange(event, session).catch((error) => {
        if (this.active) this.degrade(errorOf(error, 'Auth state reconciliation failed'))
      })
    }).data.subscription
    this.resumeUnsubscribe = this.deps.subscribeResume(() => { void this.reconcileResume() })
    const arriving = this.deps.pageSignIns?.arriving?.()
    void (arriving ? this.arrive(arriving) : this.restore())
    return () => this.stop()
  }
  /**
   * These fields of `userId` were saved. They go onto who I am now (❌ a copy taken before the save was awaited: it can be
   * the placeholder of a profile that has landed since), and stay on top of a read that fetched them before the save.
   */
  updateUser = (userId: string, fields: Partial<AuthUser>): void => {
    const user = this.snapshot.user
    if (this.snapshot.session?.user.id !== userId || user?.id !== userId) return
    this.savedFields.push({ save: ++this.saves, fields })
    this.setSnapshot({ ...this.snapshot, user: { ...user, ...fields } })
  }
  getAccessToken(): string | null { return this.snapshot.session?.access_token ?? null }
  /**
   * Who is signed in; null = nobody known. While the session is still being restored the snapshot's null is not an answer,
   * so the account it is being restored for (read from storage at start) is given instead.
   */
  ownerId(): string | null {
    if (this.snapshot.status !== 'boot-restoring') return this.snapshot.session?.user.id ?? null
    return this.deps.getPersistedSessionState().bootCandidate?.user.id ?? null
  }

  beginInteractiveLogin(): number { this.choices += 1; return ++this.interactiveAttempt }
  /** Rejects with AccountKeptError when the account shown is not left. */
  async acceptInteractiveSession(attempt: number, session: Session, reviewed?: number | null): Promise<void> {
    if (!this.active || attempt !== this.interactiveAttempt) return
    this.interactiveAttempt += 1
    // Every way another account is taken over the one shown (a switch, signing one in, an invitation) passes here.
    const shown = this.snapshot.session, leave = this.deps.pageSignIns?.leave
    if (leave && shown && shown.user.id !== session.user.id && !await (reviewed === undefined ? leave(shown, session) : leave(shown, session, reviewed))) throw new AccountKeptError()
    await this.acceptSession('SIGNED_IN', session, true)
  }

  /**
   * Show another account signed in on this device (desktop account processes, design §1; the phone, @@@phone-sign-ins):
   * the sign-in kept for it is handed over, and the page takes it as it takes a sign-in — a new identity, no reload. The
   * account shown before stays signed in: its sign-in stays kept (on the desktop its process stops). ❌ logout(): that
   * signs it out. With none kept, or one that no longer renews, the person signs in again ('needs-sign-in'). 'kept'
   * when the account shown is not left. Any other failure to take the kept sign-in (offline, a server error) rejects:
   * nothing is wrong with it.
   */
  async switchAccount(accountId: string, reviewed?: number | null): Promise<'switched' | 'kept' | 'needs-sign-in'> {
    const pageSignIns = this.keptSignIns()
    return this.inTurn(async attempt => {
      const kept = await pageSignIns.open(accountId)
      const session = kept && await this.restoredAs(this.deps.restoreSession, kept, accountId)
      if (!session) { await pageSignIns.lost(accountId); return 'needs-sign-in' as const }
      return this.takeSwitched(attempt, session, reviewed)
    })
  }

  /**
   * Show an account this device holds no sign-in for, issued to another account kept here: `issue` gets that one's access
   * token and answers the new sign-in. @@@one-renewer - a kept sign-in is renewed by whoever holds it: the account shown
   * by this coordinator already, one not shown here, in turn with switches, and written back before it is used. A renewal
   * not written back retires the kept refresh token. 'needs-sign-in' is about `viaAccountId`. ❌ Not for agent tools,
   * apps or plugins: only the app's own account rows call it (features/accounts/spaces.ts).
   */
  async enterThrough(viaAccountId: string, issue: (accessToken: string) => Promise<{ access_token: string; refresh_token: string }>, reviewed?: number | null): Promise<'switched' | 'kept' | 'needs-sign-in'> {
    const pageSignIns = this.keptSignIns()
    return this.inTurn(async attempt => {
      let accessToken = this.snapshot.session?.user.id === viaAccountId ? this.snapshot.session.access_token : null
      if (!accessToken) {
        const kept = await pageSignIns.open(viaAccountId)
        const via = kept && await this.restoredAs(pageSignIns.restoreAside, kept, viaAccountId)
        if (!via) { await pageSignIns.lost(viaAccountId); return 'needs-sign-in' as const }
        await pageSignIns.renewed(viaAccountId, via)
        accessToken = via.access_token
      }
      const issued = await issue(accessToken)
      const { data, error } = await this.deps.restoreSession(issued)
      if (error || !data.session) throw errorOf(error, 'The sign-in just issued was not taken')
      return this.takeSwitched(attempt, data.session, reviewed)
    })
  }

  private keptSignIns() {
    if (!this.deps.pageSignIns) throw new Error('Only a device that keeps several accounts signed in switches accounts')
    return this.deps.pageSignIns
  }

  /**
   * Switches go one at a time: each renews or takes over sign-ins the next one reads. 'kept', nothing done, for one the
   * person has since overtaken by signing in or out: ❌ its attempt taken only when its turn came, it replaced the account
   * just chosen.
   */
  private inTurn<T>(work: (attempt: number) => Promise<T>): Promise<T | 'kept'> {
    const asked = this.choices
    const run = this.switching.then(async () => asked === this.choices ? work(++this.interactiveAttempt) : 'kept' as const)
    this.switching = run.catch(() => {})
    return run
  }

  /** The session those tokens give, when it is that account's; null when the server refuses them. */
  private async restoredAs(restore: SessionCoordinatorDeps['restoreSession'], tokens: { access_token: string; refresh_token: string }, accountId: string): Promise<Session | null> {
    const restored = await restore(tokens)
    // Only a sign-in the server refuses needs the person again: one it could not be asked about is kept and still good.
    if (restored.error && !isPermanentAuthError(restored.error)) throw errorOf(restored.error, 'Account switch failed')
    return !restored.error && restored.data.session?.user.id === accountId ? restored.data.session : null
  }

  private async takeSwitched(attempt: number, session: Session, reviewed?: number | null): Promise<'switched' | 'kept'> {
    try {
      await this.acceptInteractiveSession(attempt, session, reviewed)
    } catch (error) {
      if (error instanceof AccountKeptError) return 'kept'
      throw error
    }
    return 'switched'
  }

  /**
   * @@@arriving - The app was moved to this server to show one account kept here (spaces.switchTo): it is taken instead of
   * the one this page showed last, which is not drawn on the way. One that cannot be taken leaves the boot as it was.
   */
  private async arrive(accountId: string): Promise<void> {
    this.arriving = true
    try {
      await this.deps.loadPersistedSession()
      if (this.deps.getPersistedSessionState().bootCandidate?.user.id !== accountId) {
        const result = await this.switchAccount(accountId)
        if (result === 'switched') return
        if (result === 'needs-sign-in') this.lostAccount = accountId
      }
    } catch (error) {
      rendererLogger('auth/session').error({ error: String(error) }, 'The account moved here to be shown could not be taken')
    } finally { this.arriving = false }
    if (!this.active) return
    await this.restore()
    // Nobody to show on this server: the login page says which account is to be signed in again, as for a lost sign-in.
    if (this.snapshot.status === 'anonymous' && this.lostAccount === accountId) this.setSnapshot({ ...this.snapshot, status: 'expired' })
  }

  /**
   * The account shown goes out of this page, signed in as it was: for a move to another server (@@@kept-server), whose
   * page must not find it. From here nothing renews or lands. Resolves to null when the person stays, else to what puts
   * it back should the move not happen.
   */
  async setAside(): Promise<(() => Promise<void>) | null> {
    const shown = this.snapshot.session
    if (!shown) return async () => {}
    const leave = this.deps.pageSignIns?.leave
    if (leave && !await leave(shown, shown)) return null
    // A renewal under way has retired the token it started with: it lands, and is kept, first.
    await this.refreshFlight?.settled
    // The native host renews the login by itself (Android): what is stored may be newer than what this page holds.
    await this.deps.loadPersistedSession()
    const stored = this.deps.getPersistedSessionState().bootCandidate
    const session = stored?.user.id === shown.user.id ? stored : this.snapshot.session
    if (!session || this.snapshot.session?.user.id !== shown.user.id) return null
    this.nextGeneration(true)
    this.leaving = true
    try {
      await this.deps.clearPersistedSession(session, this.generationAbort.signal, true)
    } catch (error) {
      // What is stored stays and the page takes it again: ❌ nothing held here is written over it.
      this.leaving = false
      await this.restore()
      throw error
    }
    return async () => {
      this.leaving = false
      await this.acceptSession('TOKEN_REFRESHED', session, false, { generation: this.nextGeneration(true) })
    }
  }

  logout(): Promise<{ success: boolean }> {
    const owner = this.snapshot.session?.user.id
    if (owner && this.logoutFlight?.owner === owner) return this.logoutFlight.done
    this.choices += 1
    const release = this.beginAuthHandoff()
    const done = this.performLogout().finally(() => { release(); if (this.logoutFlight?.done === done) this.logoutFlight = null })
    if (owner) this.logoutFlight = { owner, done }
    return done
  }
  /** Called only after native V2 reports original-owner local-complete.
   * Native already retired Auth and its mirror. This clears renderer custody
   * without another live-auth sign-out, native preparation or generic mirror clear.
   */
  async finalizeClosedOwner(ownerId: string): Promise<void> {
    const fail = () => Object.assign(new Error('Account changed during account closure cleanup'), { code: 'wrong_local_owner' })
    const sameOwner = () => {
      const owner = this.snapshot.session?.user.id
      if (owner && owner !== ownerId) throw fail()
    }
    sameOwner()
    const release = this.beginAuthHandoff()
    try {
      await this.deps.loadPersistedSession()
      sameOwner()
      const persisted = this.deps.getPersistedSessionState().bootCandidate
      if (persisted && persisted.user.id !== ownerId) throw fail()
      const original = this.snapshot.session ?? persisted
      this.interactiveAttempt += 1
      const generation = this.nextGeneration()
      const requireCurrent = () => { sameOwner(); if (!this.generationIsCurrent(generation)) throw fail() }
      // Cancel queued old-owner publication. A later login owns a new generation.
      this.mirrorVersion += 1
      abortAuthSessionBoundary()
      this.deps.clearClosedOwnerMemory?.(ownerId)
      await this.mirrorTail.catch(() => undefined)
      requireCurrent()
      await this.deps.clearClosedAccountCache?.(ownerId)
      requireCurrent()
      if (original) await this.deps.clearPersistedSession(original, this.generationAbort.signal)
      await this.deps.pageSignIns?.forget?.(ownerId)
      requireCurrent()
      const warning = this.deps.getPersistedSessionState().warning
      if (warning) throw Object.assign(new Error('Account closure storage cleanup is pending', { cause: warning }), { code: 'closure_storage_unavailable' })
      abortAuthSessionBoundary()
      this.show('ACCOUNT_CLOSED', { status: 'anonymous', session: null, user: null, error: null })
    } finally { release() }
  }
  private async performLogout(): Promise<{ success: boolean }> {
    const session = this.snapshot.session
    if (!session) return { success: true }
    if (this.deps.prepareSignOut) {
      await this.deps.prepareSignOut()
      if (this.snapshot.session !== session) return { success: false }
    }
    const decided = this.deps.decidedSignOut
    if (decided) return this.logoutDecided(session, decided, await this.commitSignOut(session, decided))
    const work = sessionWork(this.nextGeneration(), session)
    this.logoutWork = work
    abortAuthSessionBoundary()
    // @@@4395 预算只决定「我们还等不等」,**不决定那次调用结束了没有**。withAuthBudget 是 Promise.race,
    // 它不取消底层调用 —— 超时之后 signOut 仍在飞、仍持着 GoTrue 锁(取锁超时已在 #3939 移除)。
    // 此刻若把「这是我们自己要登出」的痕迹一并抹掉,等它真正落地发出 SIGNED_OUT 时就会被
    // handleAuthChange 读成「有人在背后把我们登出了」,进而走 recoverUnexpectedSignOut 去重交凭证。
    // 所以另留一个只跟随**真实落地**的标记,专门用来认领那条迟到的 SIGNED_OUT。
    // ❌ 别把这个标记绑在「调用落地」上:supabase-js 是在 _removeSession() **内部**先通知订阅者、
    // 之后 signOut 才 resolve,绑落地会漏掉那条最关键的 SIGNED_OUT。
    // 认领权只在「超出预算但**仍在飞**」时保留:调用一旦明确失败,它就不会再发 SIGNED_OUT,
    // 此后任何 SIGNED_OUT 都是真的意外签出,必须留给恢复路径(见 P1 probe:rejected signOut)。
    const signOutCall = this.deps.signOut()
    this.signOutRequested = work
    void signOutCall.then(() => {}, () => { if (this.signOutRequested === work) this.signOutRequested = null })
    const result = await withAuthBudget('signOut', signOutCall).catch((error) => ({ error, signedOutSession: undefined }))
    const { error, signedOutSession } = result
    if (error && !(error instanceof AuthCallTimeoutError) && this.signOutRequested === work) this.signOutRequested = null
    if (this.logoutWork === work) this.logoutWork = null
    if (!this.workIsCurrent(work)) return { success: false }
    if (error) {
      resetAuthSessionBoundary()
      this.scheduleRefresh(session)
      this.deps.publishSession('SESSION_RESTORED_AFTER_LOGOUT_FAILURE', session)
      this.degrade(errorOf(error, 'Logout failed'))
      throw errorOf(error, 'Logout failed')
    }
    if (signedOutSession && signedOutSession.user.id !== session.user.id) throw new Error('Signed out session owner changed')
    await ingestMessages(session.user.id, 'clear')
    if (!await this.transitionWithoutSession('anonymous', 'SIGNED_OUT', signedOutSession ?? session))
      throw this.snapshot.error ?? new Error('Logout cleanup failed')
    return { success: true }
  }

  /**
   * @@@commit-sign-out - Accounts in their own processes, a sign-out is one local commit for the account, decided in main.
   * From its start nothing of the window's is current (`leaving`, @@@one-sign-out; a new generation ends what was under
   * way), and its persisted copy goes; then main decides (the account's record, its process; the window's mirror), queued
   * behind the mirror's writes (one channel: a write sent before it lands before it). Not decided — this side's removal or
   * main failing — the account stays, with the error. Decided, nothing here brings it back.
   */
  private async commitSignOut(session: Session, decided: DecidedSignOut): Promise<{ cleanupFailed: string | null }> {
    this.nextGeneration(true)
    this.leaving = true
    const signal = this.generationAbort.signal
    try {
      await this.deps.clearPersistedSession(session, signal)
      const committing = this.mirrorTail.catch(() => undefined).then(() => decided.commit(session.user.id))
      // The queue goes on after it either way; its failure is the caller's (below), not the queue's.
      this.mirrorTail = committing.then(() => undefined, () => undefined)
      return await committing
    } catch (error) {
      this.leaving = false
      await this.deps.commitPersistedSession(session, signal)
      this.scheduleRefresh(session)
      throw error
    }
  }
  /**
   * Decided in main: the sign-out finishes here, one way, with nothing cleared twice — the persisted copy went before the
   * decision, and the mirror with it; only a mirror main could not remove is cleared again, until it goes. The server's
   * revoke after it is only reported.
   */
  private async logoutDecided(session: Session, decided: DecidedSignOut, { cleanupFailed }: { cleanupFailed: string | null }): Promise<{ success: true }> {
    const generation = this.nextGeneration()
    this.leaving = false
    this.mirrorEnd = 'signed-out'
    abortAuthSessionBoundary()
    // The account's message store is its process's data, kept with its sessions (that process has left).
    clearMessageWindows(session.user.id)
    this.show('SIGNED_OUT', { status: 'anonymous', session: null, user: null, error: this.deps.getPersistedSessionState().warning })
    if (cleanupFailed) void this.setMirrorDesired(null, { generation }, true).catch(() => undefined)
    const { error } = await withAuthBudget('signOut', decided.revoke(session)).catch((error: unknown) => ({ error }))
    if (error) {
      const unrevoked = errorOf(error, 'Logout failed')
      rendererLogger('auth/session').error({ error: unrevoked }, 'Signed out on this computer, but the server did not revoke the session')
      // Shown only while nothing came after this sign-out: a login since has a snapshot of its own.
      if (this.generationIsCurrent(generation)) this.setSnapshot({ ...this.snapshot, error: unrevoked })
    }
    return { success: true }
  }

  /**
   * 服务端拒了 `rejected` 这张通行证:换一张新的,返回新证;换不到(会话已不是它、或刷新失败)返回 null。
   * 与到期续期共用同一条 refresh 单飞,N 个请求同时被拒只换一次。当前会话已经换过证(别的请求先触发了)
   * 就直接交出当前证,不再换第二次。`validate` 用于启动验证路径:换证后按新证把身份补齐。
   */
  async recoverRejectedAccessToken(rejected: string, validate = false, gaveUp?: AbortSignal): Promise<string | null> {
    // 只替同一个人换证:请求发出后换了账号,A 的请求绝不能带着 B 的证重发。
    const current = this.snapshot.session
    if (!current || current.user.id !== subjectOf(rejected)) return null
    if (current.access_token !== rejected) return current.access_token
    // 刚换来的证又被拒:再换也不会好(比如服务端时钟/签名配置本身错了),交回常规的降级重试,别换证风暴。
    if (this.recoveredAccessTokens.has(rejected)) return null
    const next = await this.renewedFrom(rejected, true, gaveUp)
    if (next === null) return null
    this.recoveredAccessTokens.add(next)
    if (validate && this.snapshot.session) await this.validateSession(this.snapshot.session, this.generation)
    return next
  }

  /**
   * @@@credential-first (SPEC 2.2「凭证有效(过期先换)→ 读」) — the pass a data request goes out with. One being renewed
   * (the start's restore, a refresh, its retry, the new one still being stored) or known expired waits for that renewal
   * and goes with the new pass, in the order it came; null: the sign-in ended, or `gaveUp` (❌ goes to be refused).
   * A pass that is not the current sign-in's is no business of this one and goes as it is.
   */
  async usableAccessToken(sent: string, gaveUp: AbortSignal): Promise<string | null> {
    const current = this.snapshot.session
    if (!current || current.user.id !== subjectOf(sent)) return sent
    if (current.access_token !== sent) return current.access_token
    const renewing = this.restoreFlight?.accessToken === sent || this.refreshFlight?.accessToken === sent
    if (!renewing && !expired(current)) return sent
    return this.renewedFrom(sent, false, gaveUp)
  }

  /**
   * This sign-in's pass once `sent` is renewed (the renewal out is joined, one is started if none is); null once the
   * sign-in is over or another's, or `gaveUp`. `refused`: the server refused `sent`, so it is spent even if this
   * machine's clock says it is live. Only a waiting request (`gaveUp`) sits out a retry; without one (the identity check,
   * which reads again on its own clock; the host process's ask) null also means: not renewed by this turn.
   */
  private async renewedFrom(sent: string, refused: boolean, gaveUp?: AbortSignal): Promise<string | null> {
    const owner = subjectOf(sent)
    let turns = 0
    while (!gaveUp?.aborted) {
      // 上一次刷新(或启动恢复)失败、重试已经排上(退避中):那就是正在做的续期,请求等它的结果。❌ 另起一次 —— 刷新吃 429 时
      // 那会变成每个数据请求刷一次,绕过 1/2/5/10/30 s 的退避(#6723 的风暴)。❌ 当场判失败 —— 网络刚回来、下一次重试
      // 几秒后就成,读的人却先收到一个报错(睡眠唤醒后点「回到最新」)。
      // Two turns of our own at most: the flight joined may end with this very pass (the start's restore handing back the
      // stored session as it is). A live one nobody refused goes as it is; a refused or expired one gets a refresh of its
      // own. ❌ Refresh a live pass: that is one more /token, and its acceptance drops the start's identity read in
      // flight (my name stayed empty in my menu).
      if (turns < 2 && !requests.waiting('auth refresh') && !requests.waiting('auth restore')) {
        turns += 1
        await this.refresh()
      } else if (gaveUp) await this.nextSnapshot(gaveUp)
      else return null
      // The new session may be handed out by another acceptance than this refresh's own (auth-js says TOKEN_REFRESHED
      // of the same call, and the later acceptance supersedes the earlier): the renewal is over when the last one is.
      while (this.accepting) await this.accepting
      // refresh 要一次网络往返,期间可能换号:换证后再核一次是不是同一个人。
      const next = this.snapshot.session
      if (!next || next.user.id !== owner) return null
      if (next.access_token !== sent) return next.access_token
      if (!refused && !expired(next)) return sent
    }
    return null
  }
  /**
   * Every outcome of a renewal is published: a new session, a failure (degraded, its retry scheduled), the sign-in's end.
   * Over at `gaveUp` too, and the listener goes with it: an outage leaves none behind.
   */
  private nextSnapshot(gaveUp: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { unsubscribe(); gaveUp.removeEventListener('abort', done); resolve() }
      const unsubscribe = this.subscribe(done)
      gaveUp.addEventListener('abort', done)
    })
  }

  refresh(): Promise<void> {
    const session = this.snapshot.session
    if (!session) return Promise.resolve()
    // @@@boot-candidate-first 启动外壳那张候选证的恢复还在飞:getSession 正在换新它。前台对账、被拒的请求
    // 再起一次 refresh 会拿同一个旧 refresh token 再换一次(实测:恢复落地的同一刻又发一次),撞上服务端的复用检测。
    // 等恢复落地;落地后的会话由调用方重新读。
    if (this.restoreFlight?.accessToken === session.access_token) return this.restoreFlight.settled
    if (this.refreshFlight?.accessToken === session.access_token) return this.refreshFlight.settled
    const work = sessionWork(this.generation, session)
    if (!this.workIsCurrent(work)) return Promise.resolve()
    const release = this.beginAuthHandoff()
    // @@@one-refresh-call 这次续期的 flight 跟随**底层那一次真实调用**直到它落地,而不是跟随预算。
    // 预算从来不取消调用(@@@4395);以前超出预算就丢下它、退避后再发一次,而 iOS 挂起时调用冻在半路,
    // 每次重试都在 phone auth 门后面再排一个,回前台一起落地:实测挂起一小时排了 20 个,42 次 /token 打到 429,
    // 新票要等协调器约 17s 后的下一次重试才被采纳。重试从来等不到更早的结果,所以超出预算只 degrade(让界面知道),
    // 不再重试;被拒的请求和前台对账照常加入这一个 flight。调用真的失败时仍走 authCallFailed 的退避。
    const budget = setTimeout(() => {
      if (this.workIsCurrent(work)) this.degrade(new AuthCallTimeoutError('refreshSession', AUTH_CALL_TIMEOUT_MS))
    }, AUTH_CALL_TIMEOUT_MS)
    const flight = this.deps.refreshSession({ refresh_token: session.refresh_token }).then(async ({ data, error }) => {
      if (!this.workIsCurrent(work)) return
      if (error || !data.session) { await this.authCallFailed(error, 'Session refresh failed', session, 'REFRESH_EXPIRED', 'refresh', work, () => this.refresh()); return }
      if (data.session.user.id !== session.user.id) { await this.transitionWithoutSession('expired', 'REFRESH_OWNER_DRIFT', session); return }
      await this.acceptSession('TOKEN_REFRESHED', data.session, false, work)
    }).catch((error) => {
      if (!this.workIsCurrent(work)) return
      this.degrade(errorOf(error, 'Session refresh failed'))
      this.scheduleRetry('refresh', work, () => this.refresh())
    }).finally(() => clearTimeout(budget))
    const own = { accessToken: session.access_token, settled: flight }
    this.refreshFlight = own
    const clear = () => { release(); if (this.refreshFlight === own) this.refreshFlight = null }
    void flight.then(clear, clear)
    return flight
  }

  /**
   * @@@boot-candidate-first 启动先画「上一次是谁」,网络在后面跑。
   *
   * boot candidate 是本地持久化里同步可读的上一份会话。本地 IM 仓库、本地列表只需要它的 userId,
   * 不需要一张有效的通行证。所以先把它作为降级的已登录外壳发布出去,再去 getSession(令牌过期时它要联网刷新)。
   * ❌ 不再给启动单设一个更短的预算:有外壳可画之后,等待不再挡住任何人,刷新只受一般 auth 预算约束;
   * 短预算只会把一次慢但成功的刷新丢掉、拿同一个旧 refresh token 再刷(T2:连发 5 次,次次 200)。
   * 外壳期间的数据请求带着候选的通行证:过期就被服务端 401,由 recoverRejectedAccessToken 等这次恢复落地再重发,
   * 恢复失败就原样失败 —— ❌ 不会用 anon 身份打出去。永久错误照旧转 expired、落登录页(#7172)。
   */
  private async restore(generation = this.nextGeneration()): Promise<void> {
    const handoff = this.beginAuthHandoff()
    let settle!: () => void
    const settled = new Promise<void>((resolve) => { settle = resolve })
    const flight: { accessToken: string | null; settled: Promise<void> } = { accessToken: null, settled }
    this.restoreFlight = flight
    // 恢复的结果一落地(发布了新会话,或失败转入重试/过期)就放行等它的请求;❌ 不跟 generation 走,
    // 因为发布新会话本身就会换代,而换代之前那一小段请求仍然拿着候选证。
    const release = () => {
      if (this.restoreFlight === flight) this.restoreFlight = null
      settle(); handoff()
    }
    try {
      await this.deps.loadPersistedSession()
      if (!this.generationIsCurrent(generation)) return
      const candidate = this.deps.getPersistedSessionState().bootCandidate
      if (candidate && this.snapshot.session?.user.id !== candidate.user.id) {
        resetAuthSessionBoundary()
        this.show('BOOT_CANDIDATE', { status: 'degraded', session: candidate, user: userFromSession(candidate), error: null })
      }
      const shown = this.snapshot.session
      if (shown) flight.accessToken = shown.access_token
      const { data, error } = await withAuthBudget('getSession', this.deps.getSession())
      if (!this.generationIsCurrent(generation)) return
      if (error) { await this.restoreFailed(error, generation); return }
      if (data.session) await this.acceptSession('INITIAL_SESSION', data.session, true, { generation }, release)
      else if (this.deps.getPersistedSessionState().bootCandidate) await this.restoreFailed(new Error('Persisted session was not restored by auth SDK'), generation)
      else await this.transitionWithoutSession('anonymous', 'INITIAL_SESSION', null)
    } catch (error) {
      if (!this.generationIsCurrent(generation)) return
      await this.restoreFailed(error, generation)
    } finally { release() }
  }
  private restoreFailed(error: unknown, generation: number): Promise<void> {
    const session = this.deps.getPersistedSessionState().bootCandidate
    return this.authCallFailed(error, 'Session restore failed', session, 'RESTORE_EXPIRED', 'restore', { generation }, () => this.restore(generation))
  }
  /**
   * #7172 一次 auth 调用失败之后只在这里分叉:服务端已不认这份会话(isPermanentAuthError)⇒ 转「已过期」、落登录页;
   * 其余(断网、5xx、超时)⇒ 降级、按退避重试 —— ❌ 因为一次暂时失败把人登出。
   * 启动恢复此前自己判、从不查永久错误:刷新令牌已死(在别处全局登出、改了密码)时每 30 s 重试同一个死令牌,
   * 界面一直是已登录外壳 +「连不上服务器」,永远不出登录页。
   */
  private async authCallFailed(error: unknown, fallback: string, session: Session | null, expiredEvent: string,
    purpose: RetryPurpose, work: Work, retry: () => void | Promise<unknown>): Promise<void> {
    if (isPermanentAuthError(error)) { await this.transitionWithoutSession('expired', expiredEvent, session); return }
    this.degrade(errorOf(error, fallback))
    this.scheduleRetry(purpose, work, retry)
  }

  /** Booting, with no account being moved here (arrive): what the page showed last is what it shows. */
  private get awaitingFirstSession(): boolean { return this.snapshot.status === 'boot-restoring' && !this.arriving }

  private async handleAuthChange(event: string, session: Session | null): Promise<void> {
    if (!this.active || event === 'PASSWORD_RECOVERY' || this.leaving) return
    if (session) {
      if (event === 'INITIAL_SESSION' && this.awaitingFirstSession)
        await this.acceptSession(event, session, true, { generation: this.generation })
      else if ((event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED')
        && this.workIsCurrent(sessionWork(this.generation, session)))
        await this.acceptSession(event, session, false, sessionWork(this.generation, session))
      return
    }
    if (event !== 'SIGNED_OUT' || (this.logoutWork && this.workIsCurrent(this.logoutWork)) || !this.snapshot.session) return
    // #6723 auth-js 刷新失败(429 这类也算)会顺带发 SIGNED_OUT;启动恢复的 getSession 遇到过期会话也会先刷新。
    // 我们自己的续期 / 恢复 / 启动恢复还在飞时,这条就是那次调用的失败,由它的结果决定:永久错误转过期,
    // 其余走 scheduleRetry 退避。❌ 当场再恢复一次 —— 那会绕过退避。
    if (this.refreshFlight || this.recoveryFlight || this.restoring) return
    // @@@4395 我们自己发起、只是超出了预算的 signOut 落地时也会发这条。用户本来就要求登出,
    // 这是**预期内**的终态 —— 干净地转 anonymous,❌ 不要当成意外签出去做恢复(那会重交已失败的凭证)。
    if (this.signOutRequested && this.signOutRequested.generation === this.generation) {
      await ingestMessages(this.snapshot.session.user.id, 'clear')
      await this.transitionWithoutSession('anonymous', 'SIGNED_OUT', this.snapshot.session)
      return
    }
    this.degrade(new Error('Auth signed out without an explicit expiry decision'))
    await this.recoverUnexpectedSignOut()
  }

  private async acceptSession(event: string, session: Session, validate: boolean, expected?: Work, onPublished?: () => void): Promise<void> {
    if (!this.workIsCurrent(expected ?? { generation: this.generation }, false)) { onPublished?.(); return }
    const release = this.beginAuthHandoff()
    const generation = this.nextGeneration(sameIdentity(this.snapshot, session))
    const work = sessionWork(generation, session)
    let accepted!: () => void
    const accepting = this.accepting = new Promise<void>((resolve) => { accepted = resolve })
    try {
      try { await this.deps.commitPersistedSession(session, this.generationAbort.signal) }
      catch (error) { if (this.generationIsCurrent(generation)) this.degrade(errorOf(error, 'Session persistence failed')); throw error }
      if (!this.generationIsCurrent(generation)) return
      const previous = sameIdentity(this.snapshot, session) ? this.snapshot.user : null
      // #7408 Same-owner refresh keeps the generation boundary of existing data requests.
      if (previous) keepAuthSessionBoundary()
      else resetAuthSessionBoundary()
      const warning = this.deps.getPersistedSessionState().warning
      this.show(event, { status: warning ? 'degraded' : 'authenticated', session, user: previous ?? userFromSession(session), error: warning })
      this.scheduleRefresh(session)
    } finally { release(); onPublished?.(); accepted(); if (this.accepting === accepting) this.accepting = null }
    await this.setMirrorDesired(session, work)
    if (validate) await this.validateSession(session, generation)
  }

  private validateSession(session: Session, generation: number, foreground = false): Promise<void> {
    const work = sessionWork(generation, session)
    const current = this.validationFlight
    if (current && this.workIsCurrent(current.work)) {
      if (foreground && current.kind === 'automatic') {
        const run = () => {
          if (this.validationFlight !== current || !this.workIsCurrent(work)
            || this.logoutWork || this.terminalFlight || this.local.waiting('auth terminal-storage')) return
          this.resetRetry('validate')
          return this.runValidation(session, work)
        }
        const promise = current.promise.then(run, run)
        current.kind = 'automatic-with-trailing-foreground'
        current.promise = promise
        const clear = () => { if (this.validationFlight?.promise === promise) this.validationFlight = null }
        void promise.then(clear, clear)
      }
      return current.promise
    }
    if (foreground) this.resetRetry('validate')
    const promise = this.runValidation(session, work)
    this.validationFlight = { kind: foreground ? 'foreground' : 'automatic', work, promise }
    const clear = () => { if (this.validationFlight?.promise === promise) this.validationFlight = null }
    void promise.then(clear, clear)
    return promise
  }
  /**
   * @@@identity-read-is-the-person's — who I am belongs to the person, not to the pass the read went out with: a renewal of
   * the same person's pass (a new generation) does not drop it (❌ my name stayed empty in my menu for the whole run). The
   * read lands on the current session; only someone else signed in, or nobody, ends it. A pass renewed meanwhile makes the
   * old pass's refusal moot: the read goes again on the validate clock with the current one (❌ recover the old pass).
   * Only the latest read (`identityReads`) acts on its answer, whichever answers first; fields saved after it went out stay.
   */
  private async runValidation(session: Session, work: Work): Promise<void> {
    const own = () => this.workIsCurrent(work)
    const read = ++this.identityReads
    /** The account email comes with the identity check (getUser); the profile with the lookup after it (hydrateUser). */
    const checked = this.saves
    /** The session to land on while this is still the latest read of the same person signed in; null otherwise. */
    const latest = () => read === this.identityReads ? this.samePersonSignedIn(session) : null
    const retry = (error: Error) => { this.degrade(error); this.retryIdentityRead(session) }
    try {
      const { data, error } = await this.deps.getUser(session.access_token)
      if (!latest()) return
      if (error) {
        if (!own()) { this.retryIdentityRead(session); return }
        if (isRejectedAccessToken(error) && await this.recoverRejectedAccessToken(session.access_token, true) !== null) return
        // 换证路径里可能已经换了会话(刷新成功后的新代验证、或换了号),旧会话的降级别盖到新会话上。
        if (!own()) return
        // #7172 the server no longer takes this sign-in ⇒ expired; anything else ⇒ read again on the validate clock.
        if (isPermanentAuthError(error)) { await this.transitionWithoutSession('expired', 'USER_EXPIRED', session); return }
        retry(errorOf(error, 'User validation failed'))
        return
      }
      if (!data.user) { retry(new Error('Auth user response was empty without an expiry code')); return }
      if (data.user.id !== session.user.id) { await this.transitionWithoutSession('expired', 'USER_OWNER_DRIFT', this.snapshot.session); return }
      const looked = this.saves
      const user = await this.deps.hydrateUser(data.user, AbortSignal.timeout(PROFILE_TIMEOUT_MS))
      const current = latest()
      if (!current) return
      if (!user) { retry(new Error('Canonical identity profile is unavailable')); return }
      this.resetRetry('validate')
      // A field saved after this read fetched it stays on top of the answer; one saved before is in the answer.
      const landed: AuthUser = { ...user }
      for (const { save, fields } of this.savedFields) {
        for (const [key, value] of Object.entries(fields) as Array<[keyof AuthUser, never]>) {
          if (save > (key === 'email' ? checked : looked)) landed[key] = value
        }
      }
      this.savedFields = this.savedFields.filter(({ save }) => save > checked)
      this.setSnapshot({ status: this.deps.getPersistedSessionState().warning ? 'degraded' : 'authenticated', session: current, user: landed, error: this.deps.getPersistedSessionState().warning })
    } catch (error) {
      if (!latest()) return
      retry(errorOf(error, 'User hydration failed'))
    }
  }
  /** The session now signed in when it is the same person as `session` (its pass may have been renewed); null otherwise. */
  private samePersonSignedIn(session: Session): Session | null {
    const current = this.snapshot.session
    return this.active && current && sameIdentity(this.snapshot, session) ? current : null
  }
  /**
   * Reads who I am again on the validate clock, with the pass signed in when it is due (the same person's, renewed or not).
   * One key: a failure while one waits swaps in its read and keeps the turn (connection/clock.ts `failed`), so two never run.
   */
  private retryIdentityRead(session: Session): void {
    requests.failed('auth validate', () => {
      const current = this.samePersonSignedIn(session)
      if (current) void this.validateSession(current, this.generation)
    })
  }

  /** The link is up again: an expiring session refreshes now, whatever backoff its last failure set. */
  private reconcileResume(): Promise<void> {
    const { session } = this.snapshot
    if (!this.active || !session || this.logoutWork || this.terminalFlight || this.local.waiting('auth terminal-storage')) return Promise.resolve()
    const refreshDue = session.expires_at && session.expires_at * 1_000 - Date.now() <= REFRESH_EARLY_MS
    return refreshDue ? this.refresh() : this.validateSession(session, this.generation, true)
  }

  private recoverUnexpectedSignOut(): Promise<void> {
    if (this.recoveryFlight) return this.recoveryFlight
    const snapshotSession = this.snapshot.session
    if (!snapshotSession) return Promise.resolve()
    const release = this.beginAuthHandoff()
    const work = sessionWork(this.generation, snapshotSession)
    // @@@4395 恢复要优先用**持久化里的那份**,而不是内存快照里那份。走到这条路径的 SIGNED_OUT 多半由
    // 一次失败的 refresh 触发,而内存里那个 refresh token 正是刚失败的那一个;服务端开着轮换、且只有
    // 10s 的复用窗口(GOTRUE_SECURITY_REFRESH_TOKEN_REUSE_INTERVAL),把它原样再交一次基本必然换回
    // refresh_token_already_used —— 该码属于 PERMANENT_AUTH_CODES,于是一次**本可重试**的失败被我们
    // 自己升级成不可恢复的终态,用户表现为「睡一觉醒来必须重新登录」。持久化那份可能已被上一次成功的
    // 轮换写新(响应丢失但服务端已换发),优先用它;两者相同则退回原行为。
    const persisted = this.deps.getPersistedSessionState().bootCandidate
    const session = persisted && persisted.user.id === snapshotSession.user.id
      && persisted.refresh_token !== snapshotSession.refresh_token ? persisted : snapshotSession
    const flight = this.deps.restoreSession({ access_token: session.access_token, refresh_token: session.refresh_token }).then(async ({ data, error }) => {
      if (!this.workIsCurrent(work)) return
      if (error || !data.session) { await this.authCallFailed(error, 'Session recovery failed', session, 'SESSION_RESTORE_EXPIRED', 'recovery', work, () => this.recoverUnexpectedSignOut()); return }
      if (data.session.user.id !== session.user.id) { await this.transitionWithoutSession('expired', 'RECOVERY_OWNER_DRIFT', session); return }
      await this.acceptSession('SESSION_RESTORED', data.session, false, work)
    }).catch((error) => {
      if (!this.workIsCurrent(work)) return
      this.degrade(errorOf(error, 'Session recovery failed'))
      this.scheduleRetry('recovery', work, () => this.recoverUnexpectedSignOut())
    })
    this.recoveryFlight = flight
    const clear = () => { release(); if (this.recoveryFlight === flight) this.recoveryFlight = null }
    void flight.then(clear, clear)
    return flight
  }

  private transitionWithoutSession(status: 'anonymous' | 'expired', event: string, session: Session | null): Promise<boolean> {
    if (this.terminalFlight) return this.terminalFlight
    const generation = this.nextGeneration()
    // A null session is the normal initial anonymous path; there is no persisted
    // session to clean up, so publishing a cleanup warning would misclassify boot.
    if (session) this.degrade(new Error('Session cleanup pending'))
    return this.startTerminal({ generation, session, status, event })
  }
  private startTerminal(plan: TerminalPlan): Promise<boolean> {
    const flight = this.finishTerminal(plan)
    this.terminalFlight = flight
    const clear = () => { if (this.terminalFlight === flight) this.terminalFlight = null }
    void flight.then(clear, clear)
    return flight
  }
  private async finishTerminal(plan: TerminalPlan): Promise<boolean> {
    const session = plan.session, lost = plan.status === 'expired'
    if (session) try {
      await this.deps.clearPersistedSession(session, this.generationAbort.signal)
      // A sign-in the server ended keeps its account listed, to be signed in again; a sign-out takes it off this device.
      await (lost ? this.deps.pageSignIns?.lost : this.deps.pageSignIns?.forget)?.(session.user.id)
      if (!this.generationIsCurrent(plan.generation)) return false
      if (lost) this.lostAccount = session.user.id
      plan.session = null
      this.resetRetry('terminal-storage')
    } catch (error) {
      if (!this.generationIsCurrent(plan.generation)) return false
      this.degrade(errorOf(error, 'Session storage cleanup failed'))
      this.scheduleRetry('terminal-storage', sessionWork(plan.generation, session), () => this.startTerminal(plan))
      return false
    }
    if (!this.generationIsCurrent(plan.generation)) return false
    abortAuthSessionBoundary()
    this.mirrorEnd = lost ? 'lost' : 'signed-out'
    const others = lost ? await this.otherSignIns() : []
    if (!this.generationIsCurrent(plan.generation)) return false
    // While another account is tried, who is signed in is not decided yet: no login page in between.
    this.show(plan.event, { status: others.length ? 'boot-restoring' : plan.status, session: null, user: null, error: this.deps.getPersistedSessionState().warning })
    const cleared = this.setMirrorDesired(null, { generation: plan.generation }, true).then(() => true, () => false)
    // After the clear, and outside this flight: taking an account is a sign-in of its own.
    if (others.length) void cleared.then(() => this.showAnother(others, plan.generation))
    return cleared
  }

  /** The other accounts kept here that may still sign in, personal ones first. */
  private async otherSignIns(): Promise<string[]> {
    try {
      // @@@deleted-account-shows-no-other A sign-in the server ended by deleting the account: what it left here is
      // cleared only while no other account is signed in (discover in operation-record.ts and AndroidAccountClosureV2.java),
      // so none takes its place.
      if (this.lostAccount && await this.deps.pageSignIns?.deleting?.(this.lostAccount)) {
        this.lostAccount = null // nor is the login page to name it as a sign-in that ended
        return []
      }
      const kept = await this.deps.pageSignIns?.list() ?? []
      return kept.filter(row => !row.signedOut && !onAnotherServer(row) && row.accountId !== this.lostAccount)
        .sort((a, b) => Number(a.space?.kind === 'organization') - Number(b.space?.kind === 'organization'))
        .map(row => row.accountId)
    } catch (error) {
      rendererLogger('auth/session').error({ error: String(error) }, 'The accounts kept here could not be read after a sign-in was lost')
      return []
    }
  }

  /** The account shown lost its sign-in: the next one kept here that still signs in is shown, else the login page. */
  private async showAnother(accountIds: string[], generation: number): Promise<void> {
    for (const accountId of accountIds) {
      // Someone signed in meanwhile: theirs stands.
      if (!this.generationIsCurrent(generation)) return
      try {
        if (await this.switchAccount(accountId) === 'switched') return
      } catch (error) {
        rendererLogger('auth/session').error({ error: String(error) }, 'Another account kept here could not be shown')
      }
    }
    if (!this.generationIsCurrent(generation)) return
    this.setSnapshot({ status: 'expired', session: null, user: null, error: this.deps.getPersistedSessionState().warning })
  }

  /** The account whose sign-in was lost; answered once, to whoever says it. */
  takeLostAccount(): string | null {
    const lost = this.lostAccount
    this.lostAccount = null
    return lost
  }

  private async setMirrorDesired(session: Session | null, work: Work, drainAfterStop = false,
    version = ++this.mirrorVersion, attempt = 0): Promise<void> {
    const task = this.mirrorTail.catch(() => undefined).then(async () => {
      if ((!drainAfterStop && !this.workIsCurrent(work, false)) || version !== this.mirrorVersion) return
      if (session) await this.deps.writeMirror(session); else await this.deps.clearMirror(this.mirrorEnd)
    })
    this.mirrorTail = task
    try {
      await task; this.resetRetry('mirror')
      if (!session && drainAfterStop && version === this.mirrorVersion) this.setSnapshot({ ...this.snapshot, error: this.deps.getPersistedSessionState().warning })
    }
    catch (error) {
      if (!session && drainAfterStop && version === this.mirrorVersion) {
        this.setSnapshot({ ...this.snapshot, error: new Error('Session mirror cleanup pending', { cause: error }) })
        const delay = READ_STEPS_MS[Math.min(attempt, READ_STEPS_MS.length - 1)]
        setTimeout(() => {
          if (version === this.mirrorVersion) void this.setMirrorDesired(null, work, true, version, attempt + 1).catch(() => undefined)
        }, delay)
        throw error
      }
      if (!session) throw error
      if (!this.workIsCurrent(work)) return
      this.degrade(errorOf(error, 'Session mirror failed'))
      this.scheduleRetry('mirror', work, () => this.setMirrorDesired(session, work))
    }
  }
  private scheduleRetry(purpose: RetryPurpose, work: Work, action: () => void | Promise<unknown>): void {
    if (!this.workIsCurrent(work, false)) return
    this.clockOf(purpose).failed(`auth ${purpose}`, () => { if (this.workIsCurrent(work, false)) void action() })
  }
  private clockOf(purpose: RetryPurpose) { return purpose === 'terminal-storage' || purpose === 'mirror' ? this.local : requests }
  private resetRetry(purpose: RetryPurpose): void { this.clockOf(purpose).done(`auth ${purpose}`) }
  /** `samePerson`: the next session is the same person's (a renewed pass); who they are is still being read (runValidation). */
  private nextGeneration(samePerson = false): number {
    this.generationAbort.abort(); this.generationAbort = new AbortController()
    this.generation += 1; this.terminalFlight = null; this.recoveryFlight = null; this.validationFlight = null
    this.local.clear()
    for (const purpose of [...NETWORK_RETRIES, 'due']) if (!(samePerson && purpose === 'validate')) requests.done(`auth ${purpose}`)
    // Someone else, or nobody: reads of who I was are over, saves with them (moved on, ❌ reset: a number could come back).
    if (!samePerson) { this.identityReads += 1; this.savedFields = [] }
    if (this.refreshTimer) clearTimeout(this.refreshTimer); this.refreshTimer = null
    return this.generation
  }
  private generationIsCurrent(generation: number): boolean { return this.active && generation === this.generation }
  private workIsCurrent(work: Work, requireSession = true): boolean {
    if (!this.active || this.leaving || work.generation !== this.generation) return false
    if (!work.userId) return true
    const session = this.snapshot.session
    if (!session) return !requireSession
    return session.user.id === work.userId && session.access_token === work.accessToken && session.refresh_token === work.refreshToken
  }
  private scheduleRefresh(session: Session): void {
    if (!session.expires_at) return
    const delay = Math.max(1_000, session.expires_at * 1_000 - Date.now() - REFRESH_EARLY_MS)
    // With the link down nothing is renewed: it would fail, and `subscribeResume` renews it on the way back.
    this.refreshTimer = setTimeout(() => { this.refreshTimer = null; requests.when('auth due', () => { void this.refresh() }) }, delay)
  }
  private degrade(error: Error): void { this.setSnapshot({ ...this.snapshot, status: 'degraded', error }); console.error('[auth] session degraded', error) }
  /**
   * Another sign-in is shown, or none. The snapshot goes first: the bridge to the account's process follows it, the caches
   * follow the publication and read again at once. The other way round such a read was still bound to the account before,
   * and failed as it was left.
   */
  private show(event: string, snapshot: SessionCoordinatorSnapshot): void {
    this.setSnapshot(snapshot)
    this.deps.publishSession(event, snapshot.session)
  }
  private setSnapshot(snapshot: SessionCoordinatorSnapshot): void {
    // No session shown: the sign-out under way is over, in either mode (@@@one-sign-out).
    if (!snapshot.session) this.logoutFlight = null
    this.snapshot = snapshot; this.listeners.forEach((listener) => listener())
  }
  private stop(): void {
    this.active = false; this.interactiveAttempt += 1; this.nextGeneration()
    this.subscription?.unsubscribe(); this.subscription = null
    this.resumeUnsubscribe?.(); this.resumeUnsubscribe = null
  }
}
const hostSessionOf = (session: Session): HumanAuthSession => ({ user_id: session.user.id, email: accountEmail(session.user.email) || null,
  access_token: session.access_token, refresh_token: session.refresh_token,
  refresh_owner: 'desktop', updated_at: new Date().toISOString() })
async function writeHostMirror(session: Session): Promise<void> {
  if (!platform.capabilities.localHumanAuthSession) return
  await platform.writeHumanAuthSession(hostSessionOf(session))
  // The host filters SSH mappings by this mirror's owner. Renderer auth publication is earlier than this acknowledgement.
  await refreshSshMachines().catch(() => undefined)
}
async function clearHostMirror(reason: 'signed-out' | 'lost'): Promise<void> {
  if (!platform.capabilities.localHumanAuthSession) return
  await platform.clearHumanAuthSession(reason)
  await refreshSshMachines().catch(() => undefined)
}
async function deletionUnderWay(accountId: string): Promise<boolean> {
  const found = await platform.accountClosureV2?.discover()
  return found?.ownerId === accountId && ['confirming', 'processing', 'deleted', 'local-complete'].includes(found.phase)
}
export const sessionCoordinator = new SessionCoordinator({
  // The coordinator's own refresh: the one place a bare getSession is the point (@@@single-refresher, .eslintrc.cjs).
  // eslint-disable-next-line no-restricted-syntax
  getSession: () => phoneHostGetSession(() => supabase.auth.getSession()),
  getUser: (accessToken) => supabase.auth.getUser(accessToken),
  refreshSession: (session) => phoneHostRefreshSession(session.refresh_token, async () => {
    if (!phoneHostAuthAvailable()) return refreshSessionOnce(session.refresh_token)
    // A stopped native host may have rotated the token since this renderer snapshot was published.
    const raw = await mainAuthSessionStorage.storage.getItem(MAIN_AUTH_STORAGE_KEY)
    const saved = raw ? JSON.parse(raw) as Session : null
    const current = sessionCoordinator.getSnapshot().session
    const refreshToken = saved?.user.id === current?.user.id ? saved?.refresh_token : session.refresh_token
    return refreshSessionOnce(refreshToken ?? session.refresh_token)
  }),
  restoreSession: (session) => phoneHostRestoreSession(subjectOf(session.access_token), () => supabase.auth.setSession(session)),
  onAuthStateChange: (listener) => supabase.auth.onAuthStateChange((event, session) => listener(event, session)),
  // @@@6659 退出只吊销这一个会话 —— 不传 scope 时 supabase-js 默认 global,同账号所有设备一起被踢下线。
  prepareSignOut: async () => {
    if (!platform.androidNotificationSettings) return
    const { prepareAndroidPushSignOut } = await import('../mobile/android-push/startAndroidPush')
    await prepareAndroidPushSignOut()
  },
  // Chosen before anything is touched: only where main decides sign-outs (accounts in their own processes).
  decidedSignOut: platform.commitAccountSignOut && {
    commit: ownerId => platform.commitAccountSignOut!(ownerId),
    revoke: session => supabase.auth.admin.signOut(session.access_token, 'local'),
  },
  ...(platform.openPageSignIn && platform.listPageSignIns && platform.lostPageSignIn && platform.renewPageSignIn ? { pageSignIns: {
    open: platform.openPageSignIn, list: platform.listPageSignIns, lost: platform.lostPageSignIn,
    restoreAside, renewed: platform.renewPageSignIn,
    forget: platform.forgetPageSignIn,
    // ❌ not iOS: it has no account deletion, and its discover rejects, which would stop every switch.
    deleting: platform.kind === 'electron' || Capacitor.getPlatform() === 'android' ? deletionUnderWay : undefined,
    leave: platform.leavePageSignIn && ((shown, next, reviewed) => platform.leavePageSignIn!(shown, hostSessionOf(next), reviewed)),
    arriving: platform.arrivingPageSignIn } } : {}),
  signOut: () => phoneHostSignOut(() => supabase.auth.signOut({ scope: 'local' })),
  hydrateUser: hydrateIdentityAuthUser,
  publishSession: publishRendererSession,
  writeMirror: async session => {
    // The phone keeps each sign-in it takes for a switch back, renewals too (@@@phone-sign-ins).
    await platform.keepPageSignIn?.(session)
    await writeHostMirror(session)
  },
  clearMirror: clearHostMirror,
  loadPersistedSession: () => Promise.resolve(mainAuthSessionStorage.storage.getItem(MAIN_AUTH_STORAGE_KEY)),
  getPersistedSessionState: () => mainAuthSessionStorage.getState(),
  commitPersistedSession: (session, signal) => mainAuthSessionStorage.commit(session, signal),
  clearPersistedSession: (session, signal, keepsLogin) => mainAuthSessionStorage.remove(session, signal, keepsLogin),
  clearClosedAccountCache: async ownerId => {
    if (platform.kind === 'capacitor') {
      await closedPhoneOwnerQuiesceEntry.get()(ownerId)
    }
    const { eraseClosedImAccount } = await import('./imRepository')
    await eraseClosedImAccount(ownerId)
  },
  clearClosedOwnerMemory: forgetClosedPhoneHostSession,
  subscribeResume: link.onUp,
})
setAccessTokenOwner({
  usable: (sent, gaveUp) => sessionCoordinator.usableAccessToken(sent, gaveUp),
  rejected: (rejected, gaveUp) => sessionCoordinator.recoverRejectedAccessToken(rejected, false, gaveUp),
})
// @@@pushed-token-expiry - main sends with the token this window pushed and does not renew it: one it finds expired or
// refused comes back here, to the same recovery as a refused request of this window's own.
platform.subscribeHostAuthRenewal?.(spent => {
  sessionCoordinator.recoverRejectedAccessToken(spent).catch((error) => rendererLogger('auth/session').error({ error }, 'Renewal for the host process failed'))
})
setPhoneHostAuthHandoffBarrier(sessionCoordinator.captureAuthHandoff)
