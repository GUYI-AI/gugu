import { beforeEach, expect, it, vi } from 'vitest'
import { backendFetch } from '../../../../packages/core/src/shared/backendFetch'

const shown = vi.hoisted(() => [] as { kind: string; title: unknown }[])
vi.mock('sonner', () => {
  const kind = (name: string) => (title: unknown) => { shown.push({ kind: name, title }); return name }
  return { toast: Object.assign(kind('plain'), { success: kind('success'), error: kind('error'), warning: kind('warning'), info: kind('info'), dismiss: () => {} }) }
})
const { notify } = await import('../../../../apps/desktop/src/lib/notices')

const refused = () => backendFetch(async () => Response.json(
  { code: 'PT429', message: 'rate_limited', details: 'Retry after 60 seconds' }, { status: 429 }))('https://backend.invalid/rest/v1/rpc/x', { method: 'POST' })

beforeEach(() => { vi.useFakeTimers({ now: Date.now() + 60_000 }); shown.length = 0 })

it('says a refused request once: the caller\'s own failure toast is not added', async () => {
  await refused()
  notify({ title: 'Could not save', tier: 'error' })
  notify({ title: 'Could not save', variant: 'destructive' })
  expect(shown.map((toast) => toast.kind)).toEqual(['warning'])
  expect(shown[0].title).toContain('60')
})

it('keeps other notices, and failures once the refusal is past', async () => {
  await refused()
  notify({ title: 'Saved', tier: 'success' })
  notify({ title: 'Could not send', tier: 'error', action: { label: 'Retry', onClick: () => {} } })
  vi.advanceTimersByTime(2_000)
  notify({ title: 'Could not save', tier: 'error' })
  expect(shown.map((toast) => toast.kind)).toEqual(['warning', 'success', 'error', 'error'])
})
