// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useLocalCodexSignInRefresh } from '@renderer/features/settings/subscriptions/use-local-codex-sign-in-refresh'

const wiring = vi.hoisted(() => ({ refresh: vi.fn(), on: vi.fn() }))
vi.mock('@/lib/replica', () => ({ refreshTag: wiring.refresh }))
vi.mock('@renderer/lib/ipc', () => ({ onMachineEvent: wiring.on }))
vi.mock('@renderer/features/settings/subscriptions/subscription-queries', () => ({ SUBSCRIPTIONS: 'subscriptions' }))

function Fixture({ machine, providerId }: { machine: string | null; providerId: string }): ReactNode {
  useLocalCodexSignInRefresh(machine, providerId)
  return null
}

it('updates the local Codex subscription replicas and stops listening when the row leaves', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const unlisten = vi.fn()
  wiring.on.mockReturnValue(unlisten)
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<Fixture machine="other-machine" providerId="codex" />))
    await act(async () => root.render(<Fixture machine={null} providerId="claude" />))
    expect(wiring.on).not.toHaveBeenCalled()
    await act(async () => root.render(<Fixture machine={null} providerId="codex" />))
    expect(wiring.on).toHaveBeenCalledExactlyOnceWith(null, expect.objectContaining({ name: 'subscriptions:sign-in-saved' }), expect.any(Function))
    expect(wiring.refresh).not.toHaveBeenCalled()
    wiring.on.mock.calls[0]![2]({ providerId: 'codex' })
    expect(wiring.refresh).toHaveBeenCalledExactlyOnceWith('subscriptions', null, 'codex')
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
  expect(unlisten).toHaveBeenCalledOnce()
})
