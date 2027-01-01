// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computerReceipt, computerTarget, parseMyCloudComputer, prepareComputerOrder, type MyCloudComputer } from '@/lib/billing/cloudComputerOrder'
import { checkComputerOrder, offersComputerPurchase, payComputerOnWeb, submitComputerOrder } from '@/lib/billing/cloudComputerCheckout'

const mock = vi.hoisted(() => ({
  actor: 'buyer', links: true, open: vi.fn(), paying: vi.fn(), current: null as MyCloudComputer | null,
  rpc: vi.fn(), refresh: vi.fn(), tag: vi.fn(), signal: vi.fn(),
}))
vi.mock('@gugu/core/cloud/billingSchema', () => ({ billingSchema: async () => ({ rpc: mock.rpc }) }))
vi.mock('@/lib/supabase', () => ({ dataClient: {} }))
vi.mock('@/lib/sessionPublication', async load => ({ ...await load<typeof import('@/lib/sessionPublication')>(), getRendererSession: () => ({ user: { id: mock.actor } }) }))
vi.mock('@/lib/session/appLinks', () => ({ billingLinksAvailable: () => mock.links }))
vi.mock('@/lib/session/openDashboard', () => ({ openDashboard: mock.open }))
vi.mock('@/lib/replica', async original => ({ ...await original<object>(), refreshTag: mock.tag }))
vi.mock('@/lib/devices/cloudComputer', () => ({ cloudComputer: { refresh: vi.fn() } }))
vi.mock('@/lib/billing/myCloudComputer', () => ({
  myCloudComputer: { peek: () => ({ state: 'value', value: mock.current }), refresh: mock.refresh },
  cloudComputerUsage: { refresh: vi.fn() },
  setPayingCloudComputer: mock.paying,
}))

const spec = { plan_id: 'fixture', cpu_cores: 3, memory_gb: 7, disk_gb: 19 }
const quote = { ...spec, price_cny: 23, price_credits: 17.25, period_days: 11, included_hours: 13, overage_credits_per_hour: 0.39, extra_quote_part: 'preserve' }
const live = { ...spec, state: 'active', machine_id: 'a'.repeat(32), ends_at: '2030-01-20T00:00:00Z', files_until: null, can_reopen: false }
const personal = { owner_kind: 'personal', payer_id: null, purchase_blocked: null, on_sale: [quote], members: [], mine: null }
const team = { ...personal, owner_kind: 'shared', payer_id: 'organization', members: [
  { member_id: 'one', display_name: 'Member One', mine: live }, { member_id: 'two', display_name: 'Member Two', mine: null },
] }
const draft = (value: unknown, memberId: string | null) => {
  mock.current = parseMyCloudComputer(value)
  return prepareComputerOrder('buyer', mock.current, memberId, spec.plan_id)
}
const received = (order: ReturnType<typeof draft>) => ({
  request_id: order.requestId, period_id: 'period', owner_kind: order.payerId ? 'shared' : 'personal', payer_id: order.payerId,
  member_id: order.memberId, machine_id: order.machineId, plan_id: spec.plan_id, price_credits: quote.price_credits,
  state: order.machineId ? 'active' : 'being_delivered', starts_at: order.previousEnd, ends_at: order.machineId ? '2030-01-31T00:00:00Z' : null,
})

describe('cloud computer credit checkout', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mock.actor = 'buyer'
    mock.links = true
    mock.rpc.mockReturnValue({ abortSignal: mock.signal })
  })

  it('sends a personal account to the web to pay in CNY, never to the credit order', () => {
    const value = parseMyCloudComputer(personal)
    expect(value.onSale[0]!.price).toBe(quote.price_cny)
    expect(parseMyCloudComputer(team).onSale[0]!.price).toBe(quote.price_credits)
    expect(offersComputerPurchase(value)).toBe(true)
    mock.links = false
    expect(offersComputerPurchase(value)).toBe(false)
    expect(() => draft(personal, null)).toThrow()
    // 开不了付款页:不记等账。
    payComputerOnWeb(spec.plan_id)
    expect(mock.paying).not.toHaveBeenCalled()
    expect(mock.open).not.toHaveBeenCalled()
    mock.links = true
    payComputerOnWeb(spec.plan_id)
    expect(mock.paying).toHaveBeenCalledWith(spec.plan_id)
    expect(mock.open).toHaveBeenCalledWith({ computer: spec.plan_id })
    expect(mock.rpc).not.toHaveBeenCalled()
  })

  it('passes the untouched quote, never a client-selected payer, then refreshes the team’s account', async () => {
    const order = draft(team, 'two')
    expect(order.offer.quote).toBe(quote)
    mock.signal.mockResolvedValueOnce({ data: received(order), error: null })
    await expect(submitComputerOrder(order)).resolves.toEqual({ ok: true, endsAt: null })
    expect(mock.rpc).toHaveBeenCalledWith('buy_cloud_computer', {
      p_request_id: order.requestId, p_offer: quote, p_machine_id: null, p_member_id: 'two',
    })
    expect(mock.refresh).toHaveBeenCalledTimes(1)
    expect(mock.tag).toHaveBeenCalledWith('shared-billing')
  })

  it('uses only an active seat on the team and only its machine for renewal', async () => {
    mock.links = false
    const order = draft({ ...team, on_sale: [...team.on_sale, { ...quote, plan_id: 'other' }] }, 'one')
    expect(offersComputerPurchase(mock.current!)).toBe(true)
    expect(computerTarget(mock.current!, 'one').offers.map(row => row.planId)).toEqual(['fixture'])
    expect(() => prepareComputerOrder('buyer', mock.current!, 'one', 'other')).toThrow()
    expect(() => prepareComputerOrder('buyer', mock.current!, 'unlisted', 'fixture')).toThrow()
    expect(() => prepareComputerOrder('buyer', mock.current!, null, 'fixture')).toThrow()
    expect(() => computerReceipt({ ...received(order), member_id: 'two' }, order)).toThrow()
    mock.signal.mockResolvedValueOnce({ data: received(order), error: null })
    await expect(submitComputerOrder(order)).resolves.toEqual({ ok: true, endsAt: '2030-01-31T00:00:00Z' })
    expect(mock.rpc).toHaveBeenCalledWith('buy_cloud_computer', {
      p_request_id: order.requestId, p_member_id: 'one', p_offer: quote, p_machine_id: live.machine_id,
    })
    expect(mock.tag).toHaveBeenCalledWith('shared-billing')
    expect(draft(team, 'two').machineId).toBeNull()
  })

  it('does not submit when a session, configuration, period or permission changed', async () => {
    const order = draft(team, 'one')
    expect(checkComputerOrder(order, parseMyCloudComputer({ ...team, on_sale: [{ ...quote, price_credits: 44 }] }))).toBe('price_changed')
    expect(checkComputerOrder(order, parseMyCloudComputer({ ...team, purchase_blocked: 'shared_plan_required' }))).toBe('shared_plan_required')
    expect(checkComputerOrder(order, parseMyCloudComputer({ ...team, members: [{ ...team.members[0], mine: { ...live, machine_id: 'b' } }] }))).toBe('machine_changed')
    mock.actor = 'changed'
    await expect(submitComputerOrder(order)).resolves.toEqual({ ok: false, reason: 'forbidden' })
    expect(mock.rpc).not.toHaveBeenCalled()
  })

  it('refuses malformed prices, missing ownership, and reopening as a paid order', () => {
    const seat = (mine: object) => ({ ...team, members: [{ ...team.members[0], mine }] })
    expect(() => parseMyCloudComputer({ ...personal, owner_kind: undefined })).toThrow()
    expect(() => parseMyCloudComputer({ ...personal, on_sale: [{ ...quote, price_cny: -1 }] })).toThrow()
    expect(() => parseMyCloudComputer({ ...team, on_sale: [{ ...quote, price_credits: -1 }] })).toThrow()
    expect(() => draft(seat({ ...live, can_reopen: true }), 'one')).toThrow()
    expect(() => draft(seat({ ...live, state: 'being_delivered' }), 'one')).toThrow()
    expect(() => draft({ ...team, purchase_blocked: 'shared_plan_required' }, 'one')).toThrow()
    expect(() => draft(team, null)).toThrow()
  })

  it.each(['member_limit_reached', 'shared_balance_low', 'credits_exhausted', 'price_changed', 'being_deleted', 'machine_changed'])(
    'preserves the refusal %s and reloads', async message => {
      const order = draft(team, 'two')
      mock.signal.mockResolvedValueOnce({ error: { message }, data: null })
      await expect(submitComputerOrder(order)).resolves.toEqual({ ok: false, reason: message })
      expect(mock.refresh).toHaveBeenCalledTimes(1)
    },
  )

  it('clears a pending checkout when delivery failed and the service already returned the credits', async () => {
    const order = draft(team, 'two')
    mock.signal.mockRejectedValueOnce(new Error('lost response'))
    await expect(submitComputerOrder(order)).resolves.toEqual({ ok: false, reason: 'unknown' })
    mock.signal.mockResolvedValueOnce({ data: { ...received(order), state: 'not_delivered' }, error: null })
    await expect(submitComputerOrder(order)).resolves.toEqual({ ok: false, reason: 'order_closed' })
    expect(mock.rpc.mock.calls[1]).toEqual(mock.rpc.mock.calls[0])
  })

  it('blocks concurrent charges, keeps the same intent after a lost reply and resends its key', async () => {
    const order = draft(team, 'two')
    const first = Promise.withResolvers<never>()
    mock.signal.mockReturnValueOnce(first.promise)
    const inFlight = submitComputerOrder(order)
    await expect(submitComputerOrder(order)).resolves.toEqual({ ok: false, reason: 'busy' })
    first.reject(new Error('connection lost'))
    await expect(inFlight).resolves.toEqual({ ok: false, reason: 'unknown' })
    await expect(submitComputerOrder(draft(team, 'two'))).resolves.toEqual({ ok: false, reason: 'busy' })
    mock.signal.mockResolvedValueOnce({ data: received(order), error: null })
    await expect(submitComputerOrder(order)).resolves.toMatchObject({ ok: true })
    expect(mock.rpc).toHaveBeenCalledTimes(2)
    expect(mock.rpc.mock.calls[1]).toEqual(mock.rpc.mock.calls[0])
  })
})
