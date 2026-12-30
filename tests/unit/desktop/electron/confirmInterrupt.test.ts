import { expect, it, vi } from 'vitest'
import { needsAccountConfirmation } from '../../../../apps/desktop/electron/confirm-interrupt'

vi.mock('electron', () => ({ dialog: {} }))

it.each([
  [null, null, true], [null, 2, true], [1, undefined, true], [1, '1', true],
  [3, 2, true], [1, 2, true], [0, undefined, false], [2, 2, false],
] as const)('checks the live interruption count %s against the row review %s', (running, reviewed, ask) => {
  expect(needsAccountConfirmation(running, reviewed)).toBe(ask)
})
