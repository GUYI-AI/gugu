// @vitest-environment jsdom
// The team top-up dialog over a hand-driven checkout and hand-set readings: what it asks for, what it draws, and in
// which order it moves when a payment opens, an entry is replaced, a quote or entry expires and an order settles.
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Reading } from '../../../../apps/desktop/src/lib/replica'
import {
  TeamCheckoutError, type TeamCheckoutIntent, type TeamPayType, type TeamTopupOrder, type TeamTopupQuote,
} from '../../../../apps/desktop/edition-team/wire/team-topup'
import type { OpenTeamPayment } from '../../../../apps/desktop/src/features/team/topup-checkout'
import { AuthContext } from '../../../../apps/desktop/src/store/auth'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { teamMoney } from '../../../../apps/desktop/src/features/team/copy'
import { clickElement, createReactHarness, deferred, typeInto } from '../../../support/testHarness'

type Model = 'teamTopupQuote' | 'teamTopupOrder'
const f = vi.hoisted(() => {
  const listeners = new Set<() => void>(), store = { version: 0 }
  const unknown = { state: 'unknown' } as const
  const checkout = {
    read: vi.fn<() => TeamCheckoutIntent | null>(),
    clear: vi.fn<() => void>(),
    restart: vi.fn<() => Promise<TeamTopupOrder>>(),
    start: vi.fn<(quote: TeamTopupQuote, payType: TeamPayType) => Promise<TeamCheckoutIntent>>(),
    retry: vi.fn<() => Promise<TeamCheckoutIntent>>(),
  }
  return {
    unknown, checkout,
    create: vi.fn<(...args: unknown[]) => typeof checkout>(),
    openDefault: vi.fn<OpenTeamPayment>(),
    session: null as unknown as { status: string; context?: { team_id: string; membership_revision: number; role: string }; retry(): void },
    readings: { teamTopupQuote: unknown, teamTopupOrder: unknown } as Record<Model, Reading<unknown>>,
    /** The arguments of the last render's read of each replica (null = no subject). */
    args: { teamTopupQuote: null, teamTopupOrder: null } as Record<Model, unknown[] | null>,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    snapshot: () => store.version,
    emit: () => { store.version += 1; for (const listener of [...listeners]) listener() },
  }
})
vi.mock('../../../../apps/desktop/src/lib/replica', async importOriginal => {
  const { useSyncExternalStore } = await import('react')
  function useReplica(model: { name: Model }, args: unknown[] | null) {
    useSyncExternalStore(f.subscribe, f.snapshot)
    f.args[model.name] = args
    return args ? f.readings[model.name] : f.unknown
  }
  return { ...await importOriginal<typeof import('../../../../apps/desktop/src/lib/replica')>(), useReplica }
})
vi.mock('../../../../apps/desktop/src/features/team/replicas', () => ({
  teamTopupQuote: { name: 'teamTopupQuote' }, teamTopupOrder: { name: 'teamTopupOrder' },
}))
vi.mock('../../../../apps/desktop/src/features/team/topup-checkout', () => ({ createTeamTopupCheckout: f.create, openTeamPayment: f.openDefault }))
vi.mock('../../../../apps/desktop/src/features/team/context', () => ({ useTeamSession: () => f.session }))
import { TeamTopupDialog } from '../../../../apps/desktop/src/features/team/TeamTopupDialog'

const NOW = Date.UTC(2026, 11, 1, 12), PAST = Date.UTC(2020, 0, 1)
const quote = (patch: Partial<TeamTopupQuote> = {}): TeamTopupQuote => ({ id: 'quote-500', teamId: 'team-1', credits: 500,
  discountRate: '0.95', amountCny: '475.00', couponCode: null, couponDiscountCny: '0.00', expiresAt: Date.now() + 600_000, ...patch })
const intent = (patch: Partial<TeamCheckoutIntent> = {}): TeamCheckoutIntent => ({ version: 1, actorId: 'user-1', teamId: 'team-1',
  quote: quote(), payType: 'alipay', key: 'key-1', ...patch })
const order = (status: TeamTopupOrder['status'], patch: Partial<TeamTopupOrder> = {}): TeamTopupOrder => ({ id: 'gtt-1', teamId: 'team-1',
  credits: 500, amountCny: '475.00', status, ...patch })
const retryFn = () => vi.fn(async () => undefined)
const value = <V,>(read: V, retry = retryFn()): Reading<V> => ({ state: 'value', value: read, stale: false, error: null, retry })
const failed = (error: Error, retry = retryFn()): Reading<never> => ({ state: 'error', error, retry })
const money = (amount: string) => teamMoney(amount, 'zh-CN')

const PENDING = '订单尚未确认到账，付款后会自动查询。'
const EXPIRED = '本次付款入口已过期，请重新下单。原订单仍会核对到账，已付款请勿重复支付。'
const LOADING = '正在获取报价…'
const auth: ComponentProps<typeof AuthContext.Provider>['value'] = { user: { id: 'user-1', email: 'admin@example.com', nickname: 'Admin' },
  loading: false, status: 'authenticated', updateUser: () => {}, logout: async () => ({ success: true }) }
const onClose = vi.fn<() => void>(), onSettled = vi.fn<() => Promise<void>>(), openPayment = vi.fn<OpenTeamPayment>()
let harness: ReturnType<typeof createReactHarness> | null = null

const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() })
/** `payment`: the dialog's own props beyond the two callbacks; `{}` leaves `openPayment` to its default. */
async function render(payment: { openPayment?: OpenTeamPayment } = { openPayment }) {
  harness = createReactHarness()
  await harness.render(<AuthContext.Provider value={auth}>
    <TeamTopupDialog onClose={onClose} onSettled={onSettled} {...payment} />
  </AuthContext.Provider>)
  await settle()
}
async function update(patch: Partial<Record<Model, Reading<unknown>>>) {
  await act(async () => { Object.assign(f.readings, patch); f.emit() })
  await settle()
}
const unmount = () => { harness?.cleanup(); harness = null }
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')
const payButton = () => dialog()!.querySelector<HTMLButtonElement>('.gg-team-topup-pay')!
const button = (name: string) => [...dialog()!.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === name)
const group = (label: string) => dialog()!.querySelector<HTMLElement>(`[role="radiogroup"][aria-label="${label}"]`)
const radios = (label: string) => [...group(label)!.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
const checked = (label: string) => radios(label).filter(node => node.getAttribute('aria-checked') === 'true')
  .map(node => node.querySelector('b')?.textContent ?? node.textContent)
const texts = (role: 'status' | 'alert') => [...dialog()!.querySelectorAll(`[role="${role}"]`)].map(node => node.textContent)
const inputs = () => [...dialog()!.querySelectorAll<HTMLInputElement>('input')]
const keyDown = (target: HTMLElement, key: string) => act(async () => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
})

beforeEach(() => {
  setLocalePreference('zh-CN')
  f.session = { status: 'ready', context: { team_id: 'team-1', membership_revision: 7, role: 'admin' }, retry() {} }
  f.readings.teamTopupQuote = f.unknown; f.readings.teamTopupOrder = f.unknown
  f.args.teamTopupQuote = null; f.args.teamTopupOrder = null
  f.checkout.read.mockReset().mockReturnValue(null)
  f.checkout.clear.mockReset(); f.checkout.restart.mockReset(); f.checkout.start.mockReset(); f.checkout.retry.mockReset()
  f.create.mockReset().mockReturnValue(f.checkout); f.openDefault.mockReset()
  onClose.mockReset(); onSettled.mockReset().mockResolvedValue(undefined); openPayment.mockReset().mockResolvedValue({ ok: true })
})
afterEach(() => { unmount(); vi.useRealTimers() })

describe('first render', () => {
  it('builds the checkout for this member and team, reads its stored entry, then asks a quote for 500 credits', async () => {
    await render()
    expect(f.create).toHaveBeenCalledTimes(1)
    expect(f.create).toHaveBeenCalledWith('user-1', 'team-1', localStorage, openPayment)
    expect(f.checkout.read).toHaveBeenCalledTimes(1)
    expect(f.args.teamTopupQuote).toEqual(['team-1', 7, 500, ''])
    expect(f.args.teamTopupOrder).toBeNull()
    expect(dialog()!.textContent).toContain('团队充值')
    expect(radios('充值档位').map(node => node.textContent)).toEqual(['100积分', '50095 折', '10009 折', '自定义100 起'])
    expect(radios('充值档位').map(node => node.tabIndex)).toEqual([-1, 0, -1, -1])
    expect(checked('充值档位')).toEqual(['500'])
    expect(checked('支付方式')).toEqual(['支付宝'])
    expect(button('有优惠码？')).toBeDefined()
    expect(inputs()).toEqual([])
    expect(texts('status')).toEqual([LOADING])
    expect(texts('alert')).toEqual([])
    expect(payButton().textContent).toBe('支付')
    expect(payButton().disabled).toBe(true)

    await update({ teamTopupQuote: value(quote()) })
    expect(texts('status')).toEqual([])
    expect(payButton().textContent).toBe(`支付 ${money('475.00')}`)
    expect(payButton().disabled).toBe(false)
    expect(dialog()!.textContent).toContain(`已省 ${money('25.00')}`)
  })

  it('opens payments through the payment window by default', async () => {
    await render({})
    expect(f.create).toHaveBeenCalledWith('user-1', 'team-1', localStorage, f.openDefault)
  })

  it('draws nothing for an ordinary member, yet still builds the checkout and reads its stored entry', async () => {
    f.session = { status: 'ready', context: { team_id: 'team-1', membership_revision: 7, role: 'member' }, retry() {} }
    await render()
    expect(dialog()).toBeNull()
    expect(harness!.container.innerHTML).toBe('')
    expect(f.create).toHaveBeenCalledWith('user-1', 'team-1', localStorage, openPayment)
    expect(f.checkout.read).toHaveBeenCalledTimes(1)
    expect(f.args).toEqual({ teamTopupQuote: null, teamTopupOrder: null })
  })

  it('draws nothing while the team session loads (the checkout is built for no team)', async () => {
    f.session = { status: 'loading', retry() {} }
    await render()
    expect(dialog()).toBeNull()
    expect(f.create).toHaveBeenCalledWith('user-1', '', localStorage, openPayment)
  })

  it('says why a stored entry cannot be read, asks no quote and keeps pay off', async () => {
    f.checkout.read.mockImplementation(() => { throw new TeamCheckoutError('recovery_invalid') })
    await render()
    expect(texts('alert')).toEqual(['无法读取之前的订单，请联系支持人员核对。'])
    expect(texts('status')).toEqual([])
    expect(f.args.teamTopupQuote).toBeNull()
    expect(payButton().disabled).toBe(true)
  })

  it('shows a stored order instead of new amounts, and follows that order', async () => {
    f.checkout.read.mockReturnValue(intent({ orderId: 'gtt-1' }))
    await render()
    expect(group('充值档位')).toBeNull()
    expect(group('支付方式')).toBeNull()
    expect(texts('status')).toEqual([PENDING])
    expect(payButton().textContent).toBe('继续原订单支付')
    expect(payButton().disabled).toBe(false)
    expect(dialog()!.textContent).toContain(`已省 ${money('25.00')}`)
    expect(f.args.teamTopupQuote).toBeNull()
    expect(f.args.teamTopupOrder).toEqual(['team-1', 'gtt-1', '475.00', 500])
  })

  it('says why a quote cannot be read, with the quote\'s own retry', async () => {
    const retry = retryFn()
    f.readings.teamTopupQuote = failed(new TeamCheckoutError('coupon_invalid'), retry)
    await render()
    expect(texts('alert')).toEqual(['优惠码不正确，请检查后重试。重试'])
    expect(payButton().disabled).toBe(true)
    await clickElement(button('重试')!)
    expect(retry).toHaveBeenCalledTimes(1)
  })
})

describe('pay', () => {
  it('starts the shown quote with the chosen method, stays busy while it opens, then follows the accepted order', async () => {
    const offered = quote(), opened = deferred<TeamCheckoutIntent>()
    f.readings.teamTopupQuote = value(offered); f.checkout.start.mockReturnValue(opened.promise)
    await render()
    await clickElement(button('微信支付')!)
    expect(checked('支付方式')).toEqual(['微信支付'])
    await clickElement(payButton())
    expect(f.checkout.start).toHaveBeenCalledTimes(1)
    expect(f.checkout.start.mock.calls[0][0]).toBe(offered)
    expect(f.checkout.start.mock.calls[0][1]).toBe('wxpay')
    expect(f.checkout.retry).not.toHaveBeenCalled()
    expect(payButton().textContent).toBe('正在打开支付…')
    expect(payButton().disabled).toBe(true)
    expect(radios('充值档位').every(node => node.disabled)).toBe(true)
    expect(button('有优惠码？')!.disabled).toBe(true)

    await act(async () => { opened.resolve(intent({ quote: offered, payType: 'wxpay', orderId: 'gtt-1' })) })
    await settle()
    expect(payButton().textContent).toBe('继续原订单支付')
    expect(payButton().disabled).toBe(false)
    expect(group('充值档位')).toBeNull()
    expect(texts('status')).toEqual([PENDING])
    expect(f.args.teamTopupQuote).toBeNull()
    expect(f.args.teamTopupOrder).toEqual(['team-1', 'gtt-1', '475.00', 500])
    expect(f.checkout.read).toHaveBeenCalledTimes(1)
  })

  it('continues a stored order through retry, never a new start', async () => {
    const stored = intent({ orderId: 'gtt-1' }), retried = deferred<TeamCheckoutIntent>()
    f.checkout.read.mockReturnValue(stored); f.checkout.retry.mockReturnValue(retried.promise)
    await render()
    await clickElement(payButton())
    expect(f.checkout.retry).toHaveBeenCalledTimes(1)
    expect(f.checkout.retry.mock.calls[0]).toEqual([])
    expect(f.checkout.start).not.toHaveBeenCalled()
    expect(payButton().textContent).toBe('正在打开支付…')
    await act(async () => { retried.resolve({ ...stored }) })
    await settle()
    expect(payButton().textContent).toBe('继续原订单支付')
    expect(payButton().disabled).toBe(false)
  })

  it('on a failed start says why and shows the entry read back; the next attempt clears the message', async () => {
    const stored = intent({ orderId: 'gtt-1' })
    f.readings.teamTopupQuote = value(quote())
    f.checkout.read.mockReturnValueOnce(null).mockReturnValueOnce(stored)
    f.checkout.start.mockRejectedValueOnce(new TeamCheckoutError('checkout_pending'))
    await render()
    await clickElement(payButton())
    await settle()
    expect(texts('alert')).toEqual(['上一笔订单还未确认，请先查询或继续原订单。'])
    expect(f.checkout.read).toHaveBeenCalledTimes(2)
    expect(texts('status')).toEqual([PENDING])
    expect(payButton().textContent).toBe('继续原订单支付')
    expect(payButton().disabled).toBe(false)

    f.checkout.retry.mockReturnValue(deferred<TeamCheckoutIntent>().promise)
    await clickElement(payButton())
    expect(texts('alert')).toEqual([])
  })

  it('when the entry cannot be read back either, says that instead and turns paying off', async () => {
    f.readings.teamTopupQuote = value(quote())
    f.checkout.read.mockReturnValueOnce(null).mockImplementationOnce(() => { throw new TeamCheckoutError('storage_unavailable') })
    f.checkout.start.mockRejectedValueOnce(new TeamCheckoutError('dependency_unavailable'))
    await render()
    await clickElement(payButton())
    await settle()
    expect(texts('alert')).toEqual(['无法保存订单恢复信息，请检查应用存储后重试。'])
    expect(f.args.teamTopupQuote).toBeNull()
    expect(payButton().textContent).toBe('支付')
    expect(payButton().disabled).toBe(true)
  })
})

describe('restart', () => {
  const replaced = quote({ id: 'quote-2000', credits: 2000, discountRate: '0.90', amountCny: '1780.00', couponCode: 'SPRING',
    couponDiscountCny: '20.00', expiresAt: PAST })

  it('replaces an expired entry, restores its amount, method and coupon, says so, then refreshes', async () => {
    const stored = intent({ quote: replaced, payType: 'wxpay', orderId: 'gtt-1' })
    const checked2 = deferred<TeamTopupOrder>(), refreshed = deferred<void>()
    f.checkout.read.mockReturnValue(stored); f.checkout.restart.mockReturnValue(checked2.promise); onSettled.mockReturnValue(refreshed.promise)
    await render()
    expect(texts('status')).toEqual([EXPIRED])
    expect(payButton().textContent).toBe('重新下单')
    expect(dialog()!.textContent).toContain(`优惠码 SPRING 已优惠 ${money('20.00')}`)
    expect(dialog()!.textContent).toContain(`已省 ${money('220.00')}`)
    await clickElement(payButton())
    expect(f.checkout.restart).toHaveBeenCalledTimes(1)
    expect(f.checkout.restart.mock.calls[0]).toEqual([])
    expect(f.checkout.start).not.toHaveBeenCalled(); expect(f.checkout.retry).not.toHaveBeenCalled()
    expect(payButton().textContent).toBe('正在打开支付…')
    expect(payButton().disabled).toBe(true)

    await act(async () => { checked2.resolve(order('pending', { credits: 2000, amountCny: '1780.00' })) })
    await settle()
    // The form is back before the refresh answers; the dialog stays busy until it does.
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(texts('status')).toEqual(['原订单尚未到账。请核对新报价后再支付；若已付款，请等待到账，勿重复支付。', LOADING])
    expect(checked('充值档位')).toEqual(['自定义'])
    expect(checked('支付方式')).toEqual(['微信支付'])
    expect(inputs().map(node => node.value)).toEqual(['2000', 'SPRING'])
    expect(f.args.teamTopupQuote).toEqual(['team-1', 7, 2000, 'SPRING'])
    expect(f.args.teamTopupOrder).toBeNull()
    expect(payButton().textContent).toBe('正在打开支付…')
    expect(radios('充值档位').every(node => node.disabled)).toBe(true)

    await act(async () => { refreshed.resolve() })
    await settle()
    expect(payButton().textContent).toBe('支付')
    expect(payButton().disabled).toBe(true)
    expect(radios('充值档位').some(node => node.disabled)).toBe(false)
    expect(f.checkout.read).toHaveBeenCalledTimes(1)
    expect(texts('alert')).toEqual([])
  })

  it.each([
    ['paid', '充值已到账。'],
    ['failed', '原订单已结束，可重新充值。'],
  ] as const)('says a %s original order and restores a preset amount without a coupon', async (status, notice) => {
    const preset = quote({ id: 'quote-1000', credits: 1000, discountRate: '0.90', amountCny: '900.00', expiresAt: PAST })
    f.checkout.read.mockReturnValue(intent({ quote: preset, orderId: 'gtt-1' }))
    f.checkout.restart.mockResolvedValue(order(status, { credits: 1000, amountCny: '900.00' }))
    await render()
    await clickElement(payButton())
    await settle()
    expect(texts('status')).toEqual([notice, LOADING])
    expect(checked('充值档位')).toEqual(['1000'])
    expect(checked('支付方式')).toEqual(['支付宝'])
    expect(inputs()).toEqual([])
    expect(button('有优惠码？')).toBeDefined()
    expect(f.args.teamTopupQuote).toEqual(['team-1', 7, 1000, ''])
    expect(onSettled).toHaveBeenCalledTimes(1)
  })

  it('on a failed replacement says why and shows the entry read back', async () => {
    const stored = intent({ quote: replaced, orderId: 'gtt-1' })
    f.checkout.read.mockReturnValue(stored)
    f.checkout.restart.mockRejectedValueOnce(new TeamCheckoutError('dependency_unavailable'))
    await render()
    await clickElement(payButton())
    await settle()
    expect(texts('alert')).toEqual(['团队服务暂时不可用，请稍后重试。'])
    expect(f.checkout.read).toHaveBeenCalledTimes(2)
    expect(onSettled).not.toHaveBeenCalled()
    expect(texts('status')).toEqual([EXPIRED])
    expect(payButton().textContent).toBe('重新下单')
    expect(payButton().disabled).toBe(false)
  })

  it('keeps the replacement\'s own failure when the entry cannot be read back, and turns paying off', async () => {
    f.checkout.read.mockReturnValueOnce(intent({ quote: replaced, orderId: 'gtt-1' }))
      .mockImplementationOnce(() => { throw new TeamCheckoutError('storage_unavailable') })
    f.checkout.restart.mockRejectedValueOnce(new TeamCheckoutError('dependency_unavailable'))
    await render()
    await clickElement(payButton())
    await settle()
    expect(texts('alert')).toEqual(['团队服务暂时不可用，请稍后重试。'])
    expect(payButton().textContent).toBe('重新下单')
    expect(payButton().disabled).toBe(true)
  })

  it('reports a refresh that fails after the replacement like a failed replacement', async () => {
    f.checkout.read.mockReturnValueOnce(intent({ quote: replaced, orderId: 'gtt-1' })).mockReturnValueOnce(null)
    f.checkout.restart.mockResolvedValue(order('pending', { credits: 2000, amountCny: '1780.00' }))
    onSettled.mockRejectedValueOnce(new Error('refresh failed'))
    await render()
    await clickElement(payButton())
    await settle()
    expect(texts('alert')).toEqual(['操作未完成，请重试。'])
    expect(f.checkout.read).toHaveBeenCalledTimes(2)
    expect(payButton().disabled).toBe(true)
  })
})

describe('expiry tick', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW }) })

  it('redraws 1 ms after the offered quote expires: the quote turns stale and pay turns off', async () => {
    const retry = retryFn()
    f.readings.teamTopupQuote = value(quote({ expiresAt: NOW + 10_000 }), retry)
    await render()
    expect(payButton().textContent).toBe(`支付 ${money('475.00')}`)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(payButton().disabled).toBe(false)
    expect(texts('alert')).toEqual([])
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(texts('alert')).toEqual(['报价已过期，请重新获取。重试'])
    expect(payButton().textContent).toBe('支付')
    expect(payButton().disabled).toBe(true)
    await clickElement(button('重试')!)
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('turns a stored order into a replacement once its entry expires', async () => {
    f.checkout.read.mockReturnValue(intent({ orderId: 'gtt-1', quote: quote({ expiresAt: NOW + 5_000 }) }))
    await render()
    expect(texts('status')).toEqual([PENDING])
    expect(payButton().textContent).toBe('继续原订单支付')
    await act(async () => { await vi.advanceTimersByTimeAsync(5_001) })
    expect(texts('status')).toEqual([EXPIRED])
    expect(payButton().textContent).toBe('重新下单')
  })
})

describe('order settling', () => {
  it('waits while the order is pending; a paid order clears the entry, closes the cashier, says so and refreshes once', async () => {
    const stored = intent({ orderId: 'gtt-1' })
    f.checkout.read.mockReturnValue(stored); f.readings.teamTopupOrder = value(order('pending'))
    await render()
    expect(f.checkout.clear).not.toHaveBeenCalled()
    expect(openPayment).not.toHaveBeenCalled(); expect(onSettled).not.toHaveBeenCalled()
    expect(texts('status')).toEqual([PENDING])

    await update({ teamTopupOrder: value(order('paid')) })
    expect(f.checkout.clear).toHaveBeenCalledTimes(1)
    expect(openPayment).toHaveBeenCalledTimes(1)
    expect(openPayment.mock.calls[0][0]).toBe(stored)
    expect(openPayment.mock.calls[0][1]).toBe('settled')
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(f.checkout.clear.mock.invocationCallOrder[0]).toBeLessThan(openPayment.mock.invocationCallOrder[0])
    expect(openPayment.mock.invocationCallOrder[0]).toBeLessThan(onSettled.mock.invocationCallOrder[0])
    expect(texts('status')).toEqual(['充值已到账。', LOADING])
    expect(texts('alert')).toEqual([])
    expect(checked('充值档位')).toEqual(['500'])
    expect(f.args.teamTopupOrder).toBeNull()
    expect(f.args.teamTopupQuote).toEqual(['team-1', 7, 500, ''])

    // The next pay clears the notice.
    f.checkout.start.mockReturnValue(deferred<TeamCheckoutIntent>().promise)
    await update({ teamTopupQuote: value(quote()) })
    expect(texts('status')).toEqual(['充值已到账。'])
    await clickElement(payButton())
    expect(texts('status')).toEqual([])
  })

  it('says a failed order has ended', async () => {
    f.checkout.read.mockReturnValue(intent({ orderId: 'gtt-1' })); f.readings.teamTopupOrder = value(order('failed'))
    await render()
    expect(f.checkout.clear).toHaveBeenCalledTimes(1)
    expect(texts('status')).toEqual(['原订单已结束，可重新充值。', LOADING])
  })

  it('settles only once the dialog is no longer busy', async () => {
    const stored = intent({ orderId: 'gtt-1' }), retried = deferred<TeamCheckoutIntent>()
    f.checkout.read.mockReturnValue(stored); f.checkout.retry.mockReturnValue(retried.promise)
    f.readings.teamTopupOrder = value(order('pending'))
    await render()
    await clickElement(payButton())
    await update({ teamTopupOrder: value(order('paid')) })
    expect(f.checkout.clear).not.toHaveBeenCalled()
    await act(async () => { retried.resolve({ ...stored }) })
    await settle()
    expect(f.checkout.clear).toHaveBeenCalledTimes(1)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(texts('status')).toEqual(['充值已到账。', LOADING])
  })

  it('reports a failed refresh and ignores a cashier that fails to close', async () => {
    f.checkout.read.mockReturnValue(intent({ orderId: 'gtt-1' })); f.readings.teamTopupOrder = value(order('paid'))
    openPayment.mockRejectedValue(new Error('cashier gone')); onSettled.mockRejectedValue(new TeamCheckoutError('not_found'))
    await render()
    expect(f.checkout.clear).toHaveBeenCalledTimes(1)
    expect(texts('status')).toEqual(['充值已到账。', LOADING])
    expect(texts('alert')).toEqual(['没有找到该记录。'])
  })

  it('keeps the entry and says why when it cannot be cleared, and does not settle the same order again', async () => {
    f.checkout.read.mockReturnValue(intent({ orderId: 'gtt-1' })); f.readings.teamTopupOrder = value(order('paid'))
    f.checkout.clear.mockImplementation(() => { throw new TeamCheckoutError('storage_unavailable') })
    await render()
    expect(f.checkout.clear).toHaveBeenCalledTimes(1)
    expect(texts('alert')).toEqual(['无法保存订单恢复信息，请检查应用存储后重试。'])
    expect(texts('status')).toEqual([PENDING])
    expect(openPayment).not.toHaveBeenCalled(); expect(onSettled).not.toHaveBeenCalled()
    await update({ teamTopupOrder: value(order('paid')) })
    expect(f.checkout.clear).toHaveBeenCalledTimes(1)
  })

  it('says why an order cannot be read, with the order\'s own retry', async () => {
    const retry = retryFn()
    f.checkout.read.mockReturnValue(intent({ orderId: 'gtt-1' })); f.readings.teamTopupOrder = failed(new TeamCheckoutError('invalid_response'), retry)
    await render()
    expect(texts('alert')).toEqual(['团队数据未能读取，请重试。重试'])
    await clickElement(button('重试')!)
    expect(retry).toHaveBeenCalledTimes(1)
    expect(f.checkout.clear).not.toHaveBeenCalled()
  })
})

describe('unmount while a request is pending', () => {
  it('a start that fails after unmount reads nothing back', async () => {
    const opened = deferred<TeamCheckoutIntent>()
    f.readings.teamTopupQuote = value(quote()); f.checkout.start.mockReturnValue(opened.promise)
    await render()
    await clickElement(payButton())
    unmount()
    await act(async () => { opened.reject(new TeamCheckoutError('dependency_unavailable')) })
    await settle()
    expect(f.checkout.read).toHaveBeenCalledTimes(1)
  })

  it('a replacement that answers after unmount does not refresh', async () => {
    const checked2 = deferred<TeamTopupOrder>()
    f.checkout.read.mockReturnValue(intent({ orderId: 'gtt-1', quote: quote({ expiresAt: PAST }) }))
    f.checkout.restart.mockReturnValue(checked2.promise)
    await render()
    await clickElement(payButton())
    unmount()
    await act(async () => { checked2.resolve(order('pending')) })
    await settle()
    expect(onSettled).not.toHaveBeenCalled()
    expect(f.checkout.read).toHaveBeenCalledTimes(1)
  })

  it('a replacement that fails after unmount reads nothing back', async () => {
    const checked2 = deferred<TeamTopupOrder>()
    f.checkout.read.mockReturnValue(intent({ orderId: 'gtt-1', quote: quote({ expiresAt: PAST }) }))
    f.checkout.restart.mockReturnValue(checked2.promise)
    await render()
    await clickElement(payButton())
    unmount()
    await act(async () => { checked2.reject(new TeamCheckoutError('dependency_unavailable')) })
    await settle()
    expect(f.checkout.read).toHaveBeenCalledTimes(1)
  })
})

describe('controls', () => {
  it('closes unless a payment is opening', async () => {
    f.readings.teamTopupQuote = value(quote()); f.checkout.start.mockReturnValue(deferred<TeamCheckoutIntent>().promise)
    await render()
    const close = dialog()!.querySelector<HTMLButtonElement>('[aria-label="关闭"]')!
    await clickElement(close)
    expect(onClose).toHaveBeenCalledTimes(1)
    await clickElement(payButton())
    await clickElement(close)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('moves the amount and method choices with arrow keys, wrapping around and focusing the choice', async () => {
    await render()
    // Let the dialog take its opening focus first: the arrow keys move focus after it.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    await keyDown(group('充值档位')!, 'ArrowRight')
    expect(checked('充值档位')).toEqual(['1000'])
    expect(document.activeElement).toBe(radios('充值档位')[2])
    await keyDown(group('充值档位')!, 'ArrowDown')
    expect(checked('充值档位')).toEqual(['自定义'])
    expect(inputs().map(node => node.value)).toEqual(['1000'])
    await keyDown(group('充值档位')!, 'ArrowDown')
    expect(checked('充值档位')).toEqual(['100'])
    expect(f.args.teamTopupQuote).toEqual(['team-1', 7, 100, ''])
    await keyDown(group('充值档位')!, 'Enter')
    expect(checked('充值档位')).toEqual(['100'])
    await keyDown(group('支付方式')!, 'ArrowLeft')
    expect(checked('支付方式')).toEqual(['微信支付'])
    expect(document.activeElement).toBe(radios('支付方式')[1])
    await keyDown(group('支付方式')!, 'ArrowUp')
    expect(checked('支付方式')).toEqual(['支付宝'])
  })

  it('a custom amount outside the range asks no quote and says the range', async () => {
    f.readings.teamTopupQuote = value(quote())
    await render()
    await clickElement(button('自定义100 起')!)
    expect(inputs().map(node => node.value)).toEqual(['500'])
    await typeInto(inputs()[0], '99')
    expect(f.args.teamTopupQuote).toBeNull()
    expect(texts('alert')).toEqual(['请输入 100 至 100,000 的整数。'])
    expect(payButton().textContent).toBe('支付')
    expect(payButton().disabled).toBe(true)
  })

  it('a coupon counts once applied and the quote carries it; removing it asks again without one', async () => {
    f.readings.teamTopupQuote = value(quote())
    await render()
    await clickElement(button('有优惠码？')!)
    expect(button('有优惠码？')).toBeUndefined()
    expect(button('使用')!.disabled).toBe(true)
    await typeInto(inputs()[0], ' spring ')
    expect(payButton().disabled).toBe(true)
    expect(button('使用')!.disabled).toBe(false)
    expect(f.args.teamTopupQuote).toEqual(['team-1', 7, 500, ''])
    await clickElement(button('使用')!)
    expect(f.args.teamTopupQuote).toEqual(['team-1', 7, 500, 'SPRING'])
    expect(payButton().disabled).toBe(true)
    await update({ teamTopupQuote: value(quote({ couponCode: 'SPRING', couponDiscountCny: '20.00', amountCny: '455.00' })) })
    expect(payButton().textContent).toBe(`支付 ${money('455.00')}`)
    expect(payButton().disabled).toBe(false)
    expect(dialog()!.textContent).toContain(`优惠码 SPRING 已优惠 ${money('20.00')}`)
    await clickElement(button('移除')!)
    expect(inputs().map(node => node.value)).toEqual([''])
    expect(f.args.teamTopupQuote).toEqual(['team-1', 7, 500, ''])
    expect(button('移除')).toBeUndefined()
  })
})
