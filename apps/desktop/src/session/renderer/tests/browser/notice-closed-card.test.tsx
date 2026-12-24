import { expect, it } from 'vitest'
import { dismissNotice, persistentNotices, useNotice } from '@/lib/notices'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'

const key = 'closed-card-test'
function Raiser({ on }: { on: boolean }) {
  useNotice(key, on ? { title: 'Still to decide', ongoing: true } : null)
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
