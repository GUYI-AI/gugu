import { expect, it } from 'vitest'
import { isListenMode } from '@gugu/core/shared/types/chat'

it.each(['passive', 'active'])('accepts the persisted %s listen mode', (mode) => {
  expect(isListenMode(mode)).toBe(true)
})

it.each([['Active'], [' active '], [''], [null], [false], [1], [{ mode: 'active' }]])(
  'does not coerce %j into a listen mode', (value) => {
    expect(isListenMode(value)).toBe(false)
  },
)
