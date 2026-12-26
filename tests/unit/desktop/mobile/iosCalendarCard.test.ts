import { afterEach, describe, expect, it, vi } from 'vitest'
import { phoneActionByName, phoneConfirmation } from '../../../../apps/desktop/src/mobile/phone-device/phoneActionCatalog'
// @ts-expect-error -- plain ESM, packaged for the phone
import { calendarTools } from '../../../../apps/mobile/runtime/ios/calendar-tools.mjs'
// @ts-expect-error -- plain ESM, packaged for the phone
import { phoneText, setPhoneLocale } from '../../../../apps/mobile/runtime/phone-text.mjs'

// The build puts the iPhone's bridge in this place too.
// @ts-expect-error -- plain ESM, packaged for the phone
vi.mock('@capacitor/core', () => import('../../../../apps/mobile/runtime/ios/calendar-bridge.mjs'))

afterEach(() => { setPhoneLocale('zh-CN'); vi.useRealTimers() })

/** What the iPhone is asked to put on the card, and what it is asked to run. */
async function asked(actionName: string, args: Record<string, unknown>) {
  const invoke = vi.fn(async (..._: unknown[]) => ({ ok: true, data: {} }))
  const [tool] = calendarTools([{ name: 'calendar', actionName }], invoke)
  const result = await tool!.execute('call', args, undefined)
  return { result: result.details, native: invoke.mock.calls[0]?.[2], card: invoke.mock.calls[0]?.[4] as { title: string, detail: string } | undefined }
}

describe('the calendar card on an iPhone', () => {
  const lunch = { title: 'Lunch', start: '2026-12-28T15:00:00', end: '2026-12-28T16:00:00', location: 'Cafe' }

  it('says what is created and when, in the App language', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-26T09:00:00') })
    expect((await asked('calendar.events.create', lunch)).card?.title).toBe('要在手机日历里建「Lunch」（12月28日 15:00 – 16:00）吗？')
    setPhoneLocale('en-US')
    expect((await asked('calendar.events.create', lunch)).card?.title).toBe('Create "Lunch" (Dec 28, 15:00 – 16:00) in the phone\'s calendar?')
  })

  it('asks what an Android phone asks, and shows the times as the agent wrote them', async () => {
    for (const [name, args] of [['calendar.events.create', lunch], ['calendar.events.update', { event_id: '7', start: lunch.start }], ['calendar.events.delete', { event_id: '7' }]] as const) {
      const { card } = await asked(name, args)
      expect(phoneConfirmation(phoneActionByName(name), args, phoneText().questions)).toMatchObject({ message: card?.title })
      expect(card?.detail).toBe(`${name}\n${JSON.stringify(args)}`)
    }
    expect((await asked('calendar.events.create', lunch)).native).toMatchObject({ start_ms: Date.parse(lunch.start), location: 'Cafe' })
  })

  it('asks nothing to read, and nothing about arguments it cannot read', async () => {
    expect((await asked('calendar.events.list', { date: '2026-12-28' })).card).toBeUndefined()
    const unreadable = await asked('calendar.events.create', { title: 'Lunch', start: 'tomorrow' })
    expect(unreadable).toMatchObject({ result: { ok: false, code: 'invalid_args' }, native: undefined })
  })
})
