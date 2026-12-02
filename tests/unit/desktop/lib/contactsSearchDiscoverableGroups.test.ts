// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { contactsService } from '@/lib/contacts'
import { chatDb } from '@/lib/supabase'

vi.mock('@/lib/supabase', async (original) => ({
  ...await original<typeof import('@/lib/supabase')>(),
  chatDb: { rpc: vi.fn().mockResolvedValue({ data: [], error: null }) },
}))

describe('discoverable group searches', () => {
  it.each([undefined, null])('sends an empty query for a missing argument (%s)', async (query) => {
    await Reflect.apply(contactsService.searchDiscoverableGroups, contactsService, [query])

    expect(chatDb.rpc).toHaveBeenLastCalledWith('search_discoverable_groups', {
      p_query: '',
      p_limit: 30,
    })
  })
})
