// 云电脑两页此刻该画什么:账单库说买没买(lib/billing/myCloudComputer),管家说那台机器怎么样(/state)。
// 每一页都只读这一个结果,列表、详情、交付页说的话因此总对得上。
import { cloudComputerFailureKindOf, cloudComputerRetryHelps, type CloudComputerSnapshot } from '@gugu/core/cloud/cloudComputer'
import type { CloudComputerPeriod } from '@/lib/billing/myCloudComputer'

/** 挡在用户面前的事,最要紧的在前。 */
export type CloudComputerTrouble = 'lost' | 'gone' | 'out' | 'blocked' | 'wakefail'

export type CloudComputerView =
  | { kind: 'none' }
  | { kind: 'paying'; planId: string }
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

export function cloudComputerView(mine: CloudComputerPeriod | null, snapshot: CloudComputerSnapshot, paying: string | null = null): CloudComputerView {
  // 退掉的、到期而什么都没留下的,都当没有。
  const gone = !mine || mine.state === 'refunded' || (mine.state === 'expired' && !mine.filesUntil && snapshot.state === 'none')
  // 账到了那一期才变成 active / being_delivered(myCloudComputer 据此收掉 paying);在那之前都是在等。
  if (paying && mine?.state !== 'active' && mine?.state !== 'being_delivered') return { kind: 'paying', planId: paying }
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
