// 买来的云电脑,账单那一半:卖哪几种、这个账号买了什么、用到哪天(库里 `billing.my_cloud_computer()`)。
// 那台机器此刻醒没醒、交付到哪一步,问管家(lib/devices/cloudComputer);时长用了多少也问它(`/usage`)。
// 下单和退款都在网页上做,这里只跳过去。
import { billingSchema } from '@gugu/core/cloud/billingSchema'
import { platform } from '@/platform'
import { CloudComputerError, type CloudComputerClient, type CloudComputerDeleteTarget, type CloudComputerUsage } from '@gugu/core/cloud/cloudComputer'
import { rendererCloudComputerClient } from '../cloudComputerClient'
import { cloudComputer } from '../devices/cloudComputer'
import { useCapability } from '../installationCapabilities'
import { replica, useReplica, type Reading } from '../replica'
import { createSelectStore, useSelect } from '../selectStore'
import { dataClient } from '../supabase'

export type CloudComputerSpec = { planId: string; cpuCores: number; memoryGb: number; diskGb: number }

export type CloudComputerOffer = CloudComputerSpec & {
  priceCny: number
  periodDays: number
  includedHours: number
  /** 含的时长用完后,醒着每小时扣多少积分。 */
  overageCreditsPerHour: number
}

const PERIOD_STATES = ['being_delivered', 'active', 'expired', 'not_delivered', 'refunded'] as const

export type CloudComputerPeriod = CloudComputerSpec & {
  state: (typeof PERIOD_STATES)[number]
  /** 还没交付 = null。 */
  endsAt: string | null
  /** 到期的那台:文件留到哪一刻。 */
  filesUntil: string | null
  /** 删掉了而付过的时间还没用完:能免费重开一台空的。 */
  canReopen: boolean
  /** 这一期是试用:从交付起算,到点停机,没有可续的。 */
  trial: boolean
}

export type MyCloudComputer = {
  /** 这个账号能买的几种;自己不付钱的账号(团队成员)是空的。 */
  onSale: CloudComputerOffer[]
  mine: CloudComputerPeriod | null
  /** 这个账号此刻能领的试用。 */
  trial: { planId: string; hours: number } | null
}

type Row = Record<string, unknown>

function field<T>(row: Row, name: string, type: 'string' | 'number'): T {
  const value = row[name]
  if (typeof value !== type) throw new Error(`my_cloud_computer: ${name} is not a ${type}: ${JSON.stringify(value)}`)
  return value as T
}

function spec(row: Row): CloudComputerSpec {
  return {
    planId: field(row, 'plan_id', 'string'),
    cpuCores: field(row, 'cpu_cores', 'number'),
    memoryGb: field(row, 'memory_gb', 'number'),
    diskGb: field(row, 'disk_gb', 'number'),
  }
}

export function parseMyCloudComputer(value: unknown): MyCloudComputer {
  const { on_sale: onSale, mine, trial } = value as { on_sale: Row[]; mine: Row | null; trial?: Row | null }
  if (!Array.isArray(onSale)) throw new Error('my_cloud_computer: on_sale is not a list')
  let period: CloudComputerPeriod | null = null
  if (mine) {
    const state = PERIOD_STATES.find((name) => name === mine.state)
    if (!state) throw new Error(`my_cloud_computer: unknown state ${JSON.stringify(mine.state)}`)
    period = {
      ...spec(mine),
      state,
      endsAt: typeof mine.ends_at === 'string' ? mine.ends_at : null,
      filesUntil: typeof mine.files_until === 'string' ? mine.files_until : null,
      canReopen: mine.can_reopen === true,
      trial: mine.trial === true,
    }
  }
  return {
    onSale: onSale.map((row) => ({
      ...spec(row),
      priceCny: field(row, 'price_cny', 'number'),
      periodDays: field(row, 'period_days', 'number'),
      includedHours: field(row, 'included_hours', 'number'),
      overageCreditsPerHour: field(row, 'overage_credits_per_hour', 'number'),
    })),
    mine: period,
    trial: trial ? { planId: field(trial, 'plan_id', 'string'), hours: field(trial, 'hours', 'number') } : null,
  }
}

/** 点了「去付款」、还没看到账的那一种;关掉应用就忘了(付过的照样会交付,到时账上看得到)。 */
const paying = createSelectStore<string | null>(null, { scope: 'account' })

export function setPayingCloudComputer(planId: string | null): void {
  paying.set(planId)
  // 问的间隔由它定:换了就现问一次,间隔跟着重排。
  if (planId) void myCloudComputer.refresh()
}

export function usePayingCloudComputer(): string | null {
  return useSelect(paying, (value) => value)
}

/** 等钱到账、等交付的时候问得勤;平时有界面挂着才隔一阵问一次(续费、充值、退款都是在网页上做的)。 */
const AWAITING_MS = 5_000
const SHOWN_MS = 30_000

export const myCloudComputer = replica({
  // The old snapshot also held offers. A new snapshot key admits only the account's own period on restart.
  name: 'cloudComputerPurchase',
  scope: 'account',
  read: async (_owner: string): Promise<MyCloudComputer> => {
    const { data, error } = await (await billingSchema(dataClient)).rpc('my_cloud_computer')
    // A server that does not sell them by the machine has no such function: an answer, not a failure.
    if (error?.code === 'PGRST202') return { onSale: [], mine: null, trial: null }
    if (error) throw new Error(error.message)
    const value = parseMyCloudComputer(data)
    const state = value.mine?.state
    if (state === 'being_delivered' || state === 'active') paying.set(null)
    // 到账了、交付在走:走到哪一步在管家那里。
    if (state === 'being_delivered') void cloudComputer.refresh()
    return value
  },
  refreshEvery: (value) => {
    if (value?.mine?.state === 'being_delivered' || paying.get()) return AWAITING_MS
    return value && !shown(value) ? false : SHOWN_MS
  },
  // Read prices again when Market reopens, even within the same session.
  keep: 0,
  persist: { maxBytes: 4096, maxEntries: 1, kept: ({ mine }) => ({ mine, onSale: [], trial: null }) },
})

export function useMyCloudComputer(): Reading<MyCloudComputer> {
  return useReplica(myCloudComputer, [])
}

/** 有得卖,或这个账号买过(到期了、删掉了也算:文件、续费、重开都在那儿)。 */
function shown(value: MyCloudComputer, error: Error | null = null): boolean {
  return value.mine !== null || (!error && value.onSale.length > 0)
}

/**
 * 市场里要不要「云电脑」这一栏。能力 `cloud_computer` 只说这台服务器有管家,不说按台卖:
 * 没开卖、账单归团队、也没买过的账号,整栏不出现。
 */
export function useCloudComputersTab(): boolean {
  const cloud = useCapability('cloud_computer')
  const billing = useCapability('billing')
  const reading = useReplica(myCloudComputer, cloud && billing ? [] : null)
  return reading.state === 'value' && shown(reading.value, reading.error)
}

function client(): CloudComputerClient {
  const found = rendererCloudComputerClient()
  if (!found) throw new CloudComputerError(0, 'unavailable', 'cloud computer manager URL is not configured')
  return found
}

/** 这一期醒着的时长;null = 管家不记账。 */
export const cloudComputerUsage = replica({
  name: 'cloudComputerUsage',
  scope: 'account',
  read: (_owner: string): Promise<CloudComputerUsage | null> => client().usage(),
  refreshEvery: 60_000,
})

export function useCloudComputerUsage(wanted: boolean): Reading<CloudComputerUsage | null> {
  return useReplica(cloudComputerUsage, wanted ? [] : null)
}

async function changed(): Promise<void> {
  await Promise.all([cloudComputer.refresh(), myCloudComputer.refresh(), cloudComputerUsage.refresh()])
}

/** 领试用:记下来就算数,交付由管家去做。拒绝的原因是库里报的那个码。 */
export async function claimCloudComputerTrial(): Promise<void> {
  const deviceHash = await platform.readDeviceClaimHash!()
  const { error } = await (await billingSchema(dataClient)).rpc('claim_cloud_computer_trial', { p_device_hash: deviceHash })
  // 拒了:能不能领可能刚变过,重读一次。
  if (error) {
    await myCloudComputer.refresh()
    throw new CloudComputerError(0, error.message, error.message)
  }
  await changed()
}

/** 交付买来的那台:没交付成的接着装,被收回的换一台,删掉而没到期的重开。 */
export async function provisionCloudComputer(planId: string): Promise<void> {
  await client().provision(planId)
  await changed()
}

/** 删掉机器、文件、设备和上面的智能体;`target` 是确认时看着的那一台。 */
export async function removeCloudComputer(target: CloudComputerDeleteTarget): Promise<void> {
  await client().remove(target)
  await changed()
}

export async function sleepCloudComputer(): Promise<void> {
  await client().sleep()
  await changed()
}
