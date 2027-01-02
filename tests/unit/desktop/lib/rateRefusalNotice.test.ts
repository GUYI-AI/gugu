import { expect, it, vi } from 'vitest'
import { createEgress } from '../../../../packages/core/src/shared/egress'

// The configured backend, whatever the environment of the run says.
vi.mock('../../../../packages/core/src/cloud/ownServer', () => ({ ownServer: () => ({ url: 'https://backend.invalid', anonKey: 'anon' }) }))

const shown = vi.hoisted(() => [] as { kind: string; title: unknown; id: unknown }[])
vi.mock('sonner', () => {
  const kind = (name: string) => (title: unknown, options?: { id?: unknown }) => { shown.push({ kind: name, title, id: options?.id }); return options?.id }
  return { toast: Object.assign(kind('plain'), { success: kind('success'), error: kind('error'), warning: kind('warning'), info: kind('info'), dismiss: () => {} }) }
})
const { notify } = await import('../../../../apps/desktop/src/lib/notices')
const { messageForUser } = await import('../../../../apps/desktop/src/lib/account/userFacingError')

const refused = () => createEgress({ name: 'test', classify: () => null, webSocket: () => { throw new Error('none') },
  fetch: async () => Response.json({ code: 'PT429', message: 'rate_limited', details: 'Retry after 60 seconds' }, { status: 429 }),
}).fetch('https://backend.invalid/rest/v1/rpc/x', { method: 'POST' })


it('says a refused request once, known by the error and not by when it is reported', async () => {
  await refused()
  notify({ title: messageForUser({ code: 'PT429', message: 'rate_limited' }), tier: 'error' })
  notify({ title: 'Could not save', description: messageForUser(new Error('rate_limited')), variant: 'destructive' })
  notify({ title: 'Could not save', description: messageForUser(new Error('disk full')), tier: 'error' })
  expect(shown.map((toast) => toast.kind)).toEqual(['warning', 'error'])
  expect(shown[0]!.title).toContain('60')
})
