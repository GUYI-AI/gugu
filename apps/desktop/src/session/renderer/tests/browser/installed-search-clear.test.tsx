import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { InstalledManager } from '@renderer/features/apps/installed/InstalledManager'
import { InstalledItems } from '@renderer/features/apps/installed/InstalledItems'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'

vi.mock('@renderer/features/apps/installed/use-installed-machines', () => ({ useInstalledMachines: () => [] }))

it('keeps the saved filter and return target when the selected machine is offline', async () => {
  const harness = createReactHarness()
  const onPlace = vi.fn()
  try {
    await harness.render(<InstalledManager section="apps" place={{ deviceId: 'desk', query: 'notes', focusId: 'a' }}
      onPlace={onPlace} onOpenAgent={vi.fn()} onOpenApp={vi.fn()} />)
    const input = harness.container.querySelector<HTMLInputElement>('input[type="search"]')!
    expect(input.disabled).toBe(true)
    const clear = input.parentElement!.querySelector('button')!
    await act(async () => clear.click())
    expect(onPlace).not.toHaveBeenCalled()
    expect(clear.disabled).toBe(true)
  } finally { harness.cleanup() }
})

it('still clears an enabled inventory search and returns focus to the input', async () => {
  const harness = createReactHarness()
  const setQuery = vi.fn()
  try {
    await harness.render(<InstalledItems items={[]} section="apps" query="notes" setQuery={setQuery} unfolded={new Set()} setUnfolded={vi.fn()} />)
    const input = harness.container.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => input.parentElement!.querySelector('button')!.click())
    expect(setQuery).toHaveBeenCalledExactlyOnceWith('')
    expect(document.activeElement).toBe(input)
  } finally { harness.cleanup() }
})
