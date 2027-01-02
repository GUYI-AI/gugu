// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useFileSizeLimit } from '@/lib/files/fileSizeLimit'
import { followRendererSession } from '@/lib/replica'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const fixture = vi.hoisted(() => {
  const stop = vi.fn()
  return { rpc: vi.fn(), stop, follow: vi.fn((_listener: () => void) => stop) }
})
vi.mock('@/lib/billing/useSpendingPower', () => ({ onPlanChange: fixture.follow }))
vi.mock('@/lib/supabase', async original => ({ ...await original<object>(), chatDb: {
  rpc: (name: string, args: unknown) => name === 'resource_usage' ? fixture.rpc(name, args) : Promise.resolve({ data: [], error: null }),
} }))

const answer = (limit: number) => ({ error: null, data: {
  group_id: null, evaluated_at: '2033-02-03T12:00:00Z', expires_at: null,
  items: [{ key: 'file_bytes', label: 'File', used: 0, reserved: 0, limit, unit: 'bytes', shared: false, overage: 0,
    resets_at: null, warning: false, message: null, observe_only: false }],
} })
const view = createReactHarness()
afterEach(() => { view.cleanup(); followRendererSession('SIGNED_OUT', null) })

function Composer() {
  return <output>{useFileSizeLimit() ?? 'unread'}</output>
}

it('reads once for the account, whichever composers come and go, and again when the plan changes', async () => {
  fixture.rpc.mockResolvedValueOnce(answer(25)).mockResolvedValue(answer(100))
  const show = (conversation: string | null) => renderWithAppProviders(view,
    conversation ? <Composer key={conversation} /> : <></>, { auth: { id: 'owner' } })
  await show('first')
  await vi.waitFor(() => expect(view.container.textContent).toBe('25'))
  await show(null)
  await show('second')
  expect(view.container.textContent).toBe('25')
  expect(fixture.rpc).toHaveBeenCalledTimes(1)
  expect(fixture.follow).toHaveBeenCalledTimes(1)
  await act(async () => fixture.follow.mock.calls[0]![0]())
  await vi.waitFor(() => expect(view.container.textContent).toBe('100'))
  expect(fixture.rpc).toHaveBeenCalledTimes(2)

  // Another account: the previous follow ends, and this one's plan is followed from its own first composer.
  await show(null)
  await act(async () => followRendererSession('SIGNED_OUT', null))
  expect(fixture.stop).toHaveBeenCalledTimes(1)
  await renderWithAppProviders(view, <Composer key="theirs" />, { auth: { id: 'other' } })
  await vi.waitFor(() => expect(fixture.follow).toHaveBeenCalledTimes(2))
})
