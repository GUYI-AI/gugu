/** Quotes belong to the server. Keep the original object for the conditional debit, never reconstruct it from display values. */
type Row = Record<string, unknown>
export type CloudComputerSpec = { planId: string; cpuCores: number; memoryGb: number; diskGb: number }
export type CloudComputerOffer = CloudComputerSpec & {
  /** 个人账号是人民币(price_cny,网页扫码付);团队账号是积分(price_credits)。 */
  price: number; periodDays: number; includedHours: number; overageCreditsPerHour: number
  quote: Readonly<Row>
}
const STATES = ['being_delivered', 'active', 'expired', 'not_delivered', 'refunded'] as const
export type CloudComputerPeriod = CloudComputerSpec & {
  state: (typeof STATES)[number]
  machineId: string | null
  endsAt: string | null
  filesUntil: string | null
  canReopen: boolean
  /** 这一期是试用:从交付起算,到点停机,没有可续的。 */
  trial: boolean
}
export type ComputerMember = { memberId: string; name: string; mine: CloudComputerPeriod | null }
export type MyCloudComputer = {
  ownerKind: 'shared' | 'personal'
  payerId: string | null
  purchaseBlocked: string | null
  members: ComputerMember[]
  onSale: CloudComputerOffer[]
  mine: CloudComputerPeriod | null
  /** 这个账号此刻能领的试用。 */
  trial: { planId: string; hours: number } | null
}

function invalid(): never { throw new Error('Invalid cloud computer response') }
function object(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : invalid()
}
function string(value: unknown): string { return typeof value === 'string' && value.trim() ? value : invalid() }
function number(value: unknown, allowZero = false): number {
  return typeof value === 'number' && Number.isFinite(value) && (allowZero ? value >= 0 : value > 0) ? value : invalid()
}
function date(value: unknown): string | null {
  return value === null ? null : typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : invalid()
}
function spec(row: Row): CloudComputerSpec {
  return { planId: string(row.plan_id), cpuCores: number(row.cpu_cores), memoryGb: number(row.memory_gb), diskGb: number(row.disk_gb) }
}
function period(value: unknown): CloudComputerPeriod | null {
  if (value === null) return null
  const row = object(value), state = STATES.find(name => name === row.state)
  if (!state || typeof row.can_reopen !== 'boolean') return invalid()
  return { ...spec(row), state, machineId: row.machine_id === null ? null : string(row.machine_id),
    endsAt: date(row.ends_at), filesUntil: date(row.files_until), canReopen: row.can_reopen, trial: row.trial === true }
}

export function parseMyCloudComputer(value: unknown): MyCloudComputer {
  const row = object(value)
  if (!Array.isArray(row.on_sale) || !Array.isArray(row.members)
    || (row.owner_kind !== 'personal' && row.owner_kind !== 'shared')) return invalid()
  const payerId = row.payer_id === null ? null : string(row.payer_id)
  if ((row.owner_kind === 'shared') !== !!payerId || (!payerId && row.members.length)) return invalid()
  const members = row.members.map((value: unknown) => {
    const seat = object(value)
    return { memberId: string(seat.member_id), name: string(seat.display_name), mine: period(seat.mine) }
  })
  const priceField = row.owner_kind === 'shared' ? 'price_credits' : 'price_cny'
  const onSale = row.on_sale.map((value: unknown) => {
    const quote = object(value)
    return { ...spec(quote), price: number(quote[priceField]), periodDays: number(quote.period_days),
      includedHours: number(quote.included_hours, true), overageCreditsPerHour: number(quote.overage_credits_per_hour, true), quote }
  })
  if (new Set(onSale.map(plan => plan.planId)).size !== onSale.length
    || new Set(members.map(member => member.memberId)).size !== members.length) return invalid()
  // Absent from a server without trials.
  const offered = row.trial ? object(row.trial) : null
  return { ownerKind: row.owner_kind, payerId, members, mine: period(row.mine), onSale,
    trial: offered ? { planId: string(offered.plan_id), hours: number(offered.hours) } : null,
    purchaseBlocked: row.purchase_blocked === null ? null : string(row.purchase_blocked) }
}

export const computerRefusals = ['cloud_only', 'membership_required', 'shared_plan_required', 'forbidden', 'account_banned',
  'not_on_sale', 'price_changed', 'credits_exhausted', 'shared_balance_low', 'member_limit_reached',
  'has_other', 'being_delivered', 'being_deleted', 'can_reopen', 'machine_changed', 'idempotency_conflict', 'credit_unit_not_ready', 'order_closed'] as const
export type ComputerRefusal = (typeof computerRefusals)[number]
export function computerRefusal(value: unknown) { return computerRefusals.find(code => code === value) }

export function computerTarget(billing: MyCloudComputer, memberId: string | null) {
  const member = billing.members.find(item => item.memberId === memberId)
  const mine = billing.ownerKind === 'shared' ? member?.mine ?? null : billing.mine
  // A deleted machine can leave an expired historical period. Only a retained one can be renewed.
  const renewal = mine && (mine.state === 'active' || (mine.state === 'expired' && mine.filesUntil)) ? mine : null
  const refusal = billing.purchaseBlocked ?? ((billing.ownerKind === 'shared' ? !member : !!memberId) ? 'forbidden'
    : mine?.canReopen ? 'can_reopen' : mine?.state === 'being_delivered' ? 'being_delivered'
    : renewal && !renewal.machineId ? 'machine_changed' : null)
  const offers = refusal ? [] : renewal ? billing.onSale.filter(offer => offer.planId === renewal.planId) : billing.onSale
  return { member, mine, offers, machineId: renewal?.machineId ?? null, refusal: refusal ?? (offers.length ? null : 'not_on_sale') }
}

export type ComputerOrder = {
  actor: string; requestId: string; payerId: string | null; memberId: string | null; machineId: string | null
  memberName: string | null; offer: CloudComputerOffer; previousEnd: string | null
}

export function prepareComputerOrder(actor: string, billing: MyCloudComputer, memberId: string | null, planId: string): ComputerOrder {
  const target = computerTarget(billing, memberId), offer = target.offers.find(item => item.planId === planId)
  // Credit orders are the team account's; a personal account pays on the web.
  if (!actor || !billing.payerId || !offer || target.refusal) throw new Error('Cannot prepare cloud computer order')
  return { actor, requestId: crypto.randomUUID(), payerId: billing.payerId, memberId, machineId: target.machineId,
    memberName: target.member?.name ?? null, offer, previousEnd: target.machineId ? target.mine?.endsAt ?? null : null }
}

function receiptStatus(row: Row, order: ComputerOrder) {
  if (row.state === 'being_delivered') {
    if (order.machineId || row.machine_id !== null || row.ends_at !== null || row.starts_at !== null) return invalid()
    return { closed: false, endsAt: null }
  }
  if (row.state === 'not_delivered' || row.state === 'refunded' || row.state === 'expired') {
    return { closed: true, endsAt: date(row.ends_at) }
  }
  if (row.state !== 'active' || !string(row.machine_id) || !date(row.starts_at) || !date(row.ends_at)) return invalid()
  return { closed: false, endsAt: date(row.ends_at) }
}

export function computerReceipt(value: unknown, order: ComputerOrder) {
  const row = object(value)
  // A retried delivery may have become active while its first answer was in flight.
  if (row.request_id !== order.requestId || row.member_id !== order.memberId || row.payer_id !== order.payerId
    || row.owner_kind !== (order.payerId ? 'shared' : 'personal') || row.price_credits !== order.offer.price
    || row.plan_id !== order.offer.planId || (order.machineId && row.machine_id !== order.machineId)) return invalid()
  return { periodId: string(row.period_id), ...receiptStatus(row, order) }
}
