// 买来的云电脑,账单那一半:卖哪几种、这个账号买了什么、用到哪天(库里 `billing.my_cloud_computer()`)。
// 那台机器此刻醒没醒、交付到哪一步,问管家(lib/devices/cloudComputer);时长用了多少也问它(`/usage`)。
import { billingSchema } from '@gugu/core/cloud/billingSchema'
import { platform } from '@/platform'
import { CloudComputerError, type CloudComputerClient, type CloudComputerDeleteTarget, type CloudComputerUsage } from '@gugu/core/cloud/cloudComputer'
import { rendererCloudComputerClient } from '../cloudComputerClient'
import { cloudComputer } from '../devices/cloudComputer'
import { useCapability } from '../installationCapabilities'
import { replica, useReplica, type Reading } from '../replica'
import { createSelectStore, useSelect } from '../selectStore'
import { dataClient } from '../supabase'
import { parseMyCloudComputer, type MyCloudComputer } from './cloudComputerOrder'

export { parseMyCloudComputer } from './cloudComputerOrder'
export type { CloudComputerOffer, CloudComputerPeriod, CloudComputerSpec, MyCloudComputer } from './cloudComputerOrder'

const empty: MyCloudComputer = { ownerKind: 'personal', payerId: null, purchaseBlocked: 'cloud_only', members: [], onSale: [], mine: null, trial: null }

/** 个人账号点了「去付款」、还没看到账的那一种;关掉应用就忘了(付过的照样会交付,到时账上看得到)。 */
const paying = createSelectStore<string | null>(null, { scope: 'account' })

export function setPayingCloudComputer(planId: string | null): void {
  paying.set(planId)
  // 问的间隔由它定:换了就现问一次,间隔跟着重排。
  if (planId) void myCloudComputer.refresh()
}

export function usePayingCloudComputer(): string | null {
  return useSelect(paying, (value) => value)
}

const AWAITING_MS = 5_000
const SHOWN_MS = 30_000

export const myCloudComputer = replica({
  // The old snapshot also held offers. A new snapshot key admits only the account's own period on restart.
  name: 'cloudComputerCreditPeriod',
  scope: 'account',
  read: async (_owner: string): Promise<MyCloudComputer> => {
    const { data, error } = await (await billingSchema(dataClient)).rpc('my_cloud_computer')
    // A server that does not sell them by the machine has no such function: an answer, not a failure.
    if (error?.code === 'PGRST202') return empty
    if (error) throw new Error(error.message)
    const value = parseMyCloudComputer(data)
    const state = value.mine?.state
    if (state === 'being_delivered' || state === 'active') paying.set(null)
    // 到账了、交付在走:走到哪一步在管家那里。
    if (state === 'being_delivered') void cloudComputer.refresh()
    return value
  },
  refreshEvery: (value) => {
    if (value?.mine?.state === 'being_delivered' || value?.members.some(member => member.mine?.state === 'being_delivered') || paying.get()) return AWAITING_MS
    return value && !shown(value) ? false : SHOWN_MS
  },
  // Read prices again when Market reopens, even within the same session.
  keep: 0,
  persist: { maxBytes: 4096, maxEntries: 1, kept: ({ mine, ownerKind, payerId }) => ({ ...empty, mine, ownerKind, payerId }) },
})

export function useMyCloudComputer(): Reading<MyCloudComputer> {
  return useReplica(myCloudComputer, [])
}

/** 有得卖,或这个账号买过(到期了、删掉了也算:文件、续费、重开都在那儿)。 */
function shown(value: MyCloudComputer, error: Error | null = null): boolean {
  return value.mine !== null || (!error && (value.onSale.length > 0 || value.members.length > 0 || value.purchaseBlocked === 'membership_required' || value.purchaseBlocked === 'shared_plan_required'))
}

/**
 * 市场里要不要「云电脑」这一栏。能力 `cloud_computer` 只说这台服务器有管家,不说按台卖:
 * 由报价、购买资格及已购周期决定是否展示。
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
