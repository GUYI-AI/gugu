import { beforeEach, expect, it, vi } from 'vitest'
import { groupFileLink } from '@gugu/core/shared/ui/guguLink'
import { citedGroupFileIds, readCitedFileEditors } from '../../../../apps/desktop/src/lib/files/citedFileEditors'

const { rpc, single } = vi.hoisted(() => ({ rpc: vi.fn(), single: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { rpc } }))

const fileId = '213f2846-dc28-4bba-8566-21da62b2d731'
const otherId = '11111111-1111-4111-8111-111111111111'

beforeEach(() => {
  vi.resetAllMocks()
  single.mockResolvedValue({ data: { created_by: 'creator', updated_by: 'editor' }, error: null })
  rpc.mockReturnValue({ select: () => ({ single }) })
})

it('canonicalizes only file identities, independent of prose, duplicate links and selected places', () => {
  expect(citedGroupFileIds([
    'malformed gugu-file://not-an-id',
    groupFileLink(fileId.toUpperCase(), { at: { line: 4 } }),
    groupFileLink(otherId),
    groupFileLink(fileId, { stamp: '2026-12-10T00:00:00Z' }),
  ])).toEqual([otherId, fileId])
})

it('reads each canonical item once and returns its creators and last editors', async () => {
  const citation = groupFileLink(fileId)
  const editors = await readCitedFileEditors(citedGroupFileIds([citation, citation]), 'sender')
  expect(editors).toEqual(['creator', 'editor'])
  expect(rpc.mock.calls).toEqual([['workspace_get_as', { p_item_id: fileId, p_as_user_id: 'sender' }]])
})

it('distinguishes a refused file read from a file with no editors', async () => {
  const error = { message: 'permission denied for function workspace_get_as', code: '42501', details: null, hint: null }
  single.mockResolvedValue({ data: null, error })
  await expect(readCitedFileEditors([fileId], 'sender')).rejects.toEqual(error)
})
