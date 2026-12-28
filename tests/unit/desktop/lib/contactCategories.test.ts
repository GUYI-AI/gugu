// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { followRendererSession } from '@/lib/replica'
import { contactCategories, saveCategories } from '@/lib/contactCategories'
import { listenAccount } from '@/lib/connection'

const db = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock('@/lib/connection', () => import('../../../support/quietConnection'))
vi.mock('@/lib/supabase', () => ({
  identityDb: {
    from(table: string) {
      if (table !== 'user_settings') throw new Error(table)
      function query(values?: unknown) {
        const filters = new Map<string, string>()
        return {
          eq(key: string, value: string) { filters.set(key, value); return this },
          select() { return this },
          abortSignal() { return this },
          maybeSingle() { return values ? db.write(values, filters) : db.read(filters) },
        }
      }
      return { select: () => query(), update: query, insert: query }
    },
  },
}))

const row = (members: string[], version: number) => ({
  scope: 'contact-groups',
  config: { items: [{ id: 'project', name: 'Project', members }] },
  updated_at: new Date(version).toISOString(),
})
afterEach(() => {
  followRendererSession('SIGNED_OUT', null)
  vi.clearAllMocks()
})

it('retries a version conflict with both devices’ additions and scopes every request to this account', async () => {
  followRendererSession('SIGNED_IN', 'owner')
  db.read.mockResolvedValueOnce({ data: row([], 1) }).mockResolvedValueOnce({ data: row(['person:remote'], 2) })
  db.write.mockResolvedValueOnce({ data: null }).mockImplementationOnce(async data => ({ data }))
  await saveCategories([{ kind: 'members', id: 'project', add: ['chat:local'], remove: [] }])
  expect(db.write).toHaveBeenCalledTimes(2)
  const [values, filters] = db.write.mock.calls[1]!
  expect(Object.fromEntries(filters)).toEqual({ user_id: 'owner', scope: 'contact-groups', updated_at: new Date(2).toISOString() })
  expect(values.config.items[0].members).toEqual(['person:remote', 'chat:local'])
  for (const [read] of db.read.mock.calls) expect(Object.fromEntries(read)).toEqual({ user_id: 'owner', scope: 'contact-groups' })
})

it('refreshes from the private channel only for this scope and drops the list on account change', async () => {
  followRendererSession('SIGNED_IN', 'viewer')
  db.read.mockResolvedValue({ data: row([], 1) })
  const release = contactCategories.hold()
  try {
    await contactCategories.fetch()
    const listener = vi.mocked(listenAccount).mock.calls.find(([id, event]) => id === 'viewer' && event === 'setting_changed')![2]
    db.read.mockResolvedValue({ data: row(['chat:other'], 2) })
    const before = db.read.mock.calls.length
    listener({ setting: { scope: 'user' } })
    expect(db.read).toHaveBeenCalledTimes(before)
    listener({ setting: { scope: 'contact-groups' } })
    await vi.waitFor(() => expect(contactCategories.peekValue()?.[0]?.members).toEqual(['chat:other']))
  } finally { release() }
  followRendererSession('SIGNED_IN', 'another')
  expect(contactCategories.peek().state).toBe('unknown')
})

it('rejects denied reads without replacing the list with an empty setting', async () => {
  followRendererSession('SIGNED_IN', 'denied')
  db.read.mockResolvedValue({ data: null, error: { message: 'permission denied' } })
  await expect(saveCategories([{ kind: 'delete', id: 'project' }])).rejects.toThrow('permission denied')
  expect(db.write).not.toHaveBeenCalled()
})
