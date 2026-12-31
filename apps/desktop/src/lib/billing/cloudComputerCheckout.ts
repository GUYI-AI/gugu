import { Capacitor } from '@capacitor/core'
import { billingSchema } from '@gugu/core/cloud/billingSchema'
import { dataClient } from '../supabase'
import { getRendererSession } from '../sessionPublication'
import { refreshTag } from '../replica'
import { createSelectStore, useSelect } from '../selectStore'
import { cloudComputer } from '../devices/cloudComputer'
import { billingLinksAvailable } from '../session/appLinks'
import { openDashboard } from '../session/openDashboard'
import { refreshSpendingPower } from './useSpendingPower'
import { cloudComputerUsage, myCloudComputer, setPayingCloudComputer } from './myCloudComputer'
import { computerReceipt, computerRefusal, computerTarget, type ComputerOrder, type ComputerRefusal, type MyCloudComputer } from './cloudComputerOrder'

// 个人账号在网页上扫码付,不问会员;团队账号在这儿用共享积分买。
export function offersComputerPurchase(billing: MyCloudComputer) {
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios') return false
  return !billing.purchaseBlocked && billing.onSale.length > 0 && (billing.ownerKind === 'shared' ? billing.members.length > 0 : billingLinksAvailable())
}

/** 个人账号付款:去网页扫码,回来等账到。 */
export function payComputerOnWeb(planId: string): void {
  setPayingCloudComputer(planId)
  openDashboard({ computer: planId })
}

type Pending = { order: ComputerOrder; busy: boolean }
const pending = createSelectStore<Pending | null>(null, { scope: 'account' })
export const usePendingComputer = () => useSelect(pending, value => value)

export function checkComputerOrder(order: ComputerOrder, current: MyCloudComputer): ComputerRefusal | null {
  if (order.payerId !== current.payerId) return 'forbidden'
  if (!current.purchaseBlocked && !current.onSale.length) return 'not_on_sale'
  if (!offersComputerPurchase(current)) return computerRefusal(current.purchaseBlocked) ?? 'forbidden'
  const target = computerTarget(current, order.memberId)
  if (target.refusal) return computerRefusal(target.refusal) ?? 'forbidden'
  if (target.machineId !== order.machineId || (target.member?.name ?? null) !== order.memberName
    || (order.machineId && target.mine?.endsAt !== order.previousEnd)) return 'machine_changed'
  const live = target.offers.find(offer => offer.planId === order.offer.planId)
  if (!live) return 'not_on_sale'
  return JSON.stringify(live.quote) === JSON.stringify(order.offer.quote) ? null : 'price_changed'
}

type Outcome = { ok: true; endsAt: string | null } | { ok: false; reason: ComputerRefusal | 'unknown' | 'busy' }

function checkoutRefusal(error: { message: string; code: string }): ComputerRefusal | undefined {
  const reason = computerRefusal(error.message)
  if (reason) return reason
  if (error.code === '42501') return 'forbidden'
  if (error.code === 'PGRST202') return 'not_on_sale'
}

/** One confirmed charge at a time, even across remounts. An unknown answer keeps the exact RPC for a safe retry. */
export async function submitComputerOrder(order: ComputerOrder): Promise<Outcome> {
  const last = pending.get()
  if (last && (last.busy || last.order !== order)) return { ok: false, reason: 'busy' }
  const owner = () => getRendererSession()?.user.id === order.actor
  if (!owner()) return { ok: false, reason: 'forbidden' }
  const entry = { order, busy: true }
  const stillCurrent = () => owner() && pending.get() === entry
  pending.set(entry)
  let unresolved = !!last
  try {
    const schema = await billingSchema(dataClient)
    if (!stillCurrent()) return { ok: false, reason: 'forbidden' }
    if (!last) {
      const current = myCloudComputer.peek()
      if (current.state !== 'value' || current.error) return { ok: false, reason: 'price_changed' }
      const reason = checkComputerOrder(order, current.value)
      if (reason) return { ok: false, reason }
    }
    unresolved = true
    const { data, error } = await schema.rpc('buy_cloud_computer', {
      p_request_id: order.requestId, p_offer: order.offer.quote, p_member_id: order.memberId, p_machine_id: order.machineId,
    }).abortSignal(AbortSignal.timeout(30_000))
    if (!stillCurrent()) return { ok: false, reason: 'forbidden' }
    if (error) {
      const refusal = checkoutRefusal(error)
      if (!refusal) return { ok: false, reason: 'unknown' }
      unresolved = false
      await myCloudComputer.refresh()
      return { ok: false, reason: refusal }
    }
    const receipt = computerReceipt(data, order)
    unresolved = false
    // A failed refresh cannot turn a confirmed charge into a second attempt.
    await Promise.allSettled([myCloudComputer.refresh(), cloudComputer.refresh(), cloudComputerUsage.refresh(),
      order.payerId ? refreshTag('shared-billing') : refreshSpendingPower()])
    if (receipt.closed) return { ok: false, reason: 'order_closed' }
    return { ok: true, endsAt: receipt.endsAt }
  } catch {
    return { ok: false, reason: 'unknown' }
  } finally {
    if (pending.get() === entry) pending.set(unresolved ? { order, busy: false } : null)
  }
}
