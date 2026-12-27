import { expect, it } from 'vitest'
import { dismissNotice, persistentNotices, useNotice } from '@/lib/notices'
import { followRendererSession } from '@/lib/replica'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'

const key = 'closed-card-test'
function Raiser({ on }: { on: boolean | undefined }) {
  useNotice(key, on ? { title: 'Still to decide', ongoing: true } : on === false ? null : undefined)
  return null
}
const card = () => persistentNotices.read().find((notice) => notice.key === key)

it('keeps a closed card closed when its raiser leaves and comes back, and shows it again once the matter has ended', async () => {
  const first = createReactHarness()
  await first.render(<Raiser on />)
  expect(card()?.deferred).toBe(false)
  persistentNotices.close(key)
  expect(card()?.deferred).toBe(true)
  // The page that raised it goes (another account is shown): the card leaves the screen.
  first.cleanup()
  expect(card()).toBeUndefined()

  const again = createReactHarness()
  try {
    await again.render(<Raiser on />)
    expect(card()?.deferred).toBe(true)
    await again.render(<Raiser on={false} />)
    expect(card()).toBeUndefined()
    await again.render(<Raiser on />)
    expect(card()?.deferred).toBe(false)
  } finally {
    again.cleanup()
    dismissNotice(key)
  }
})

it('forgets a closed card for a matter that ended while the card was not up, and only once that is known', async () => {
  const before = createReactHarness()
  await before.render(<Raiser on />)
  persistentNotices.close(key)
  before.cleanup()

  const again = createReactHarness()
  try {
    // Not read yet: says nothing about the matter.
    await again.render(<Raiser on={undefined} />)
    await again.render(<Raiser on />)
    expect(card()?.deferred).toBe(true)
    again.cleanup()
    // Read: it ended while nobody was showing it. The next time is a new matter.
    const later = createReactHarness()
    await later.render(<Raiser on={false} />)
    await later.render(<Raiser on />)
    expect(card()?.deferred).toBe(false)
    later.cleanup()
  } finally {
    dismissNotice(key)
  }
})

it('does not let another account’s 「over」 forget what this one closed', async () => {
  const shows = async (account: string, on: boolean) => {
    followRendererSession('SIGNED_IN', account)
    const page = createReactHarness()
    await page.render(<Raiser on={on} />)
    const state = card()?.deferred
    page.cleanup()
    return state
  }
  try {
    await shows('account-a', true)
    const open = createReactHarness()
    await open.render(<Raiser on />)
    persistentNotices.close(key)
    open.cleanup()
    await shows('account-b', false)
    expect(await shows('account-a', true)).toBe(true)
    await shows('account-a', false)
    expect(await shows('account-a', true)).toBe(false)
  } finally {
    followRendererSession('SIGNED_OUT', null)
    dismissNotice(key)
  }
})
