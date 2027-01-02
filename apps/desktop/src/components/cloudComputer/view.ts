// 云电脑两页此刻该画什么:账单库说买没买(lib/billing/myCloudComputer),管家说那台机器怎么样(/state)。
// 每一页都只读这一个结果,列表、详情、交付页说的话因此总对得上。
import { cloudComputerFailureKindOf, cloudComputerRetryHelps, type CloudComputerSnapshot } from '@gugu/core/cloud/cloudComputer'
import type { CloudComputerPeriod } from '@/lib/billing/myCloudComputer'

/** 挡在用户面前的事,最要紧的在前。 */
export type CloudComputerTrouble = 'lost' | 'gone' | 'out' | 'blocked' | 'wakefail'

export type CloudComputerView =
  | { kind: 'none' }
  | { kind: 'refunding'; planId: string }
  | { kind: 'delivering'; planId: string; failed: boolean }
  /** 删掉了、付过的时间还没用完:可以免费重开。 */
  | { kind: 'spare'; planId: string }
  | { kind: 'computer'; planId: string; trouble: CloudComputerTrouble | null; power: 'awake' | 'asleep' | 'waking' }

/** The wake response can be newer than both the account and the controller snapshot. */
export function wakeTrouble(code: string | null): CloudComputerTrouble | null {
  if (!code) return null
  if (code === 'computer_lost') return 'lost'
  if (code === 'expired') return 'gone'
  if (code === 'credits_exhausted' || code === 'shared_balance_low') return 'out'
  return cloudComputerRetryHelps(cloudComputerFailureKindOf({ code })) ? null : 'blocked'
}

export function cloudComputerView(mine: CloudComputerPeriod | null, snapshot: CloudComputerSnapshot): CloudComputerView {
  // 退掉的、到期而什么都没留下的,都当没有。
  const gone = !mine || mine.state === 'refunded' || (mine.state === 'expired' && !mine.filesUntil && snapshot.state === 'none')
  if (gone) return { kind: 'none' }
  const { planId } = mine
  if (mine.state === 'not_delivered') return { kind: 'refunding', planId }
  if (mine.state === 'being_delivered') {
    return snapshot.reason === 'refund_due' ? { kind: 'refunding', planId } : { kind: 'delivering', planId, failed: snapshot.state === 'error' }
  }
  return delivered(mine, snapshot)
}

/** 交付过的那一台。 */
function delivered(mine: CloudComputerPeriod, snapshot: CloudComputerSnapshot): CloudComputerView {
  const { planId } = mine
  const power = snapshot.state === 'awake' || snapshot.state === 'waking' ? snapshot.state : 'asleep'
  const computer = (trouble: CloudComputerTrouble | null): CloudComputerView => ({ kind: 'computer', planId, trouble, power })
  if (snapshot.reason === 'computer_lost') return computer('lost')
  if (mine.state === 'expired') return computer('gone')
  if (snapshot.state === 'none') return mine.canReopen ? { kind: 'spare', planId } : { kind: 'delivering', planId, failed: false }
  // 重开、换机也是一次交付,走同一页。
  if (snapshot.state === 'provisioning') return { kind: 'delivering', planId, failed: false }
  if (snapshot.state === 'error' && snapshot.progress) return { kind: 'delivering', planId, failed: true }
  return computer(wakeTrouble(snapshot.reason ?? null) ?? (snapshot.state === 'error' ? 'wakefail' : null))
}

/** 唤醒等待屏上的三步,按先后。 */
export const CLOUD_WAKE_STEPS = ['machine', 'service', 'connect'] as const

/** 唤醒此刻走到哪一步:管家还没说醒 = 恢复机器 / 检查服务;说醒了、人还在等 = 连接它上面的 server。 */
export function cloudWakeStep(snapshot: CloudComputerSnapshot): (typeof CLOUD_WAKE_STEPS)[number] {
  if (snapshot.state === 'awake') return 'connect'
  return snapshot.wakeStep ?? 'machine'
}
