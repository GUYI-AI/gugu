// 余额 + 额度窗口的**唯一**读模型(lib/replica)。
//
// 以前侧栏、积分面板、额度页、低额横幅各写一套 useEffect + 各自的刷新节奏,同一时刻能读出
// 不一样的余额。现在只有这一份:一份数据、一套刷新,读到的必然是同一份。数据跟账号走(换号、登出才清),
// ❌ 跟订阅者走 —— 关掉订阅页再开,上一次的读数立刻在。
// 取不到就说取不到 —— 余额与窗口两条链路各自落地,一条挂了不会把另一条一起吞掉,也绝不
// 用 0 之类的假数字顶上。
import { useMemo, useSyncExternalStore } from 'react'
import { officialServicesEnabled } from '@gugu/core/cloud/optionalServices'
import { followInstallationCapabilities, useCapability } from '../installationCapabilities'
import { deriveSpendingPower, quotaSpendWindows, type SpendingPower } from '@gugu/core/billing'
import { link } from '../connection/link'
import { listenAccount } from '../connection'
import { refreshFailure, replica, useReplica } from '../replica'
import type { CreditAmount } from '@gugu/core/billing/creditAmount'
import type { QuotaWindows } from './quota'
import { membershipProjection, type Membership } from './membership'
import { readCreditV2Account } from './v2/runtime'
import { rendererLogger } from '../log'
import { i18n, useLocale } from '@/i18n'

const planLog = rendererLogger('billing/plan')

export interface SpendingSnapshot {
  /** unknown = 这个账号在这台设备上还没读到过;界面画占位,❌ 画「—」或 0。 */
  state: 'unknown' | 'value' | 'error'
  membership: Membership | null
  /** The plan was returned but this client cannot interpret it; credits can still be readable. */
  membershipError: string | null
  creditVersion: string | null
  /** null = 还没取到或取不到,**不是** 0。 */
  balance: CreditAmount | null
  balanceError: string | null
  /** 非 null 即已通过领域校验(政策自洽),下游可以直接推导,不必再防一手。 */
  windows: QuotaWindows | null
  /** 取不到,或服务端政策自相矛盾(推导出的短窗上限与回包不符)—— 都在这里响,不静默挑一个来信。 */
  windowsError: string | null
  /** 余额与窗口都在时才有。这是「还能花多少」的唯一来源。 */
  power: SpendingPower | null
  /** 计费版本:库的广播、回到前台各推进一次;用量页据此重取会员。 */
  activityRevision: number
}

const UNKNOWN_SNAPSHOT: SpendingSnapshot = {
  state: 'unknown',
  membership: null,
  membershipError: null,
  creditVersion: null,
  balance: null,
  balanceError: null,
  windows: null,
  windowsError: null,
  power: null,
  activityRevision: 0,
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** What one read of the account returned, kept as plain data (the snapshot across restarts stores it as is). */
const creditAccount = replica({
  name: 'creditAccount',
  scope: 'account',
  read: async () => {
    const account = await readCreditV2Account()
    if (account.windows) quotaSpendWindows(account.windows)
    return {
      plan: account.plan,
      balance: account.balance,
      windows: account.windows,
      creditVersion: JSON.stringify(account.meta),
      balanceError: account.balanceError === null ? null : message(account.balanceError),
      windowsError: account.windowsError === null ? null : message(account.windowsError),
    }
  },
  persist: { maxBytes: 2048, maxEntries: 1 },
  // 实时那一路(广播)只在有人看着时挂着;数据本身跟账号走,没人看也不清。
  watch: { start: (owner) => watchBilling(owner) },
  // Fed by that feed (and read again when it starts): ❌ read again by every surface that shows the credits.
  fresh: Infinity,
  toldBy: 'events',
})

// 计费版本:库的计费广播推进一次;用量页据此重读积分日表与流水。
let activityRevision = 0
const revisionListeners = new Set<() => void>()
function bumpActivity(): void {
  activityRevision += 1
  revisionListeners.forEach((listener) => listener())
}

function refreshAll(): void {
  if (!officialServicesEnabled()) return
  void creditAccount.refresh()
}

function watchBilling(userId: string): () => void {
  const stops = [
    listenAccount(userId, 'spending_power_changed', () => {
      bumpActivity()
      refreshAll()
    }),
    readOnReturn(),
  ]
  return () => { for (const stop of stops) stop() }
}

/** A read on its way is joined, ❌ restarted: the second request in the same moment. */
const readNow = (): void => { if (!creditAccount.isFetching()) void creditAccount.reread().catch(() => undefined) }

/**
 * A membership bought on the web is pushed nowhere (#5899, #7056), so the credits are read on every return to the app while
 * a surface shows them or follows the plan; with neither, when they are next shown. ❌ Another model read for coming back.
 * To be deleted once the server sends `spending_power_changed` for a membership too (sync spec §6.5).
 */
const readOnReturn = (): (() => void) => link.onReturn(readNow)

/**
 * The account's plan changed (a membership bought, renewed or lapsed): what it unlocks may differ. While followed, the
 * credits are read on every return to the app, whether or not a surface shows them.
 */
export function onPlanChange(listener: () => void): () => void {
  // Plans exist only where the installation runs billing; followed from the moment it says so, however late that is.
  let stopFollowing: (() => void) | null = null
  const follow = () => { if (!stopFollowing && officialServicesEnabled()) stopFollowing = followPlan(listener) }
  const stopCapabilities = followInstallationCapabilities(follow)
  follow()
  return () => { stopCapabilities(); stopFollowing?.() }
}

function followPlan(listener: () => void): () => void {
  const planOf = (reading: ReturnType<typeof creditAccount.peek>): string | null =>
    (reading.state === 'value' ? JSON.stringify(reading.value.plan ?? null) : null)
  let seen = planOf(creditAccount.peek())
  const stopChanges = creditAccount.subscribe([], ({ reading }) => {
    const plan = planOf(reading)
    if (plan === null) return
    if (seen !== null && plan !== seen) {
      planLog.info({ from: seen, to: plan }, 'the account plan changed: following surfaces read again')
      listener()
    } else if (seen === null) planLog.info({ plan }, 'the account plan is known (followed from here)')
    seen = plan
  })
  if (seen === null) readNow()
  const stopReturns = readOnReturn()
  return () => { stopReturns(); stopChanges() }
}

/** 手动催一次(充值回来、用户点刷新)。 */
export function refreshSpendingPower(): Promise<void> {
  return officialServicesEnabled() ? creditAccount.refresh() : Promise.resolve()
}

export function useSpendingPower(user: { id: string } | null): SpendingSnapshot {
  const userId = useCapability('billing') ? user?.id ?? null : null
  const reading = useReplica(creditAccount, userId ? [] : null)
  // The snapshot holds words in the app's language (membershipError): redrawn when the language changes.
  const { resolvedLocale } = useLocale()
  const revision = useSyncExternalStore(
    (listener) => { revisionListeners.add(listener); return () => { revisionListeners.delete(listener) } },
    () => activityRevision,
  )

  return useMemo((): SpendingSnapshot => {
    if (reading.state === 'unknown') return { ...UNKNOWN_SNAPSHOT, activityRevision: revision }
    // 一次读失败就整份不要了、说清为什么:❌ 留着上一次的余额(#2503,没读到的数不冒充现在的数)。
    const failure = refreshFailure(reading)
    if (failure) {
      return { ...UNKNOWN_SNAPSHOT, state: 'error', balanceError: message(failure), windowsError: message(failure), activityRevision: revision }
    }
    const account = (reading as Extract<typeof reading, { state: 'value' }>).value
    // An absent or unreadable plan leaves membership unknown. Only a known Free tier means free.
    const plan = account.plan ? membershipProjection(account.plan) : null
    return {
      state: 'value',
      membership: plan?.state === 'value' ? plan.value : null,
      membershipError: plan?.state === 'unreadable' ? i18n.t('membership.invalidTier', { ns: 'settings', lng: resolvedLocale }) : null,
      creditVersion: account.creditVersion,
      balance: account.balance,
      balanceError: account.balanceError,
      windows: account.windows,
      windowsError: account.windowsError,
      power: account.balance === null || account.windows === null ? null : deriveSpendingPower(account.balance, account.windows),
      activityRevision: revision,
    }
  }, [reading, revision, resolvedLocale])
}
