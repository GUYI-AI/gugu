import { beforeEach, expect, it, vi } from 'vitest'
import { groupFileLink } from '@gugu/core/shared/ui/guguLink'
import { citeRecipientIds } from '../../../../apps/desktop/src/lib/files/citedFileEditors'

const { rpc, logError, single } = vi.hoisted(() => ({ rpc: vi.fn(), logError: vi.fn(), single: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { rpc } }))
vi.mock('../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => ({ error: logError }) }))

const fileId = '213f2846-dc28-4bba-8566-21da62b2d731'
const citation = groupFileLink(fileId)

beforeEach(() => {
  vi.resetAllMocks()
  single.mockResolvedValue({ data: { created_by: 'creator', updated_by: 'sender' }, error: null })
  rpc.mockImplementation((method: string) => method === 'workspace_get_as'
    ? { select: () => ({ single }) }
    : Promise.resolve({ data: [{ made_by: 'old-editor' }, { made_by: 'creator' }, { made_by: 'outside' }], error: null }))
})

it('keeps file order, deduplicates editors and addresses only other group members', async () => {
  const recipients = await citeRecipientIds('chat', `${citation} ${citation}?v=2`, 'sender', ['old-editor', 'sender', 'creator'])
  expect(recipients).toEqual(['creator', 'old-editor'])
  const args = { p_item_id: fileId, p_as_user_id: 'sender' }
  expect(rpc.mock.calls).toEqual([['workspace_get_as', args], ['workspace_versions_as', args]])
})

it('reports a refused file read and leaves the recipients empty', async () => {
  const error = new Error('permission denied')
  single.mockResolvedValue({ data: null, error })
  await expect(citeRecipientIds('chat', citation, 'sender', ['creator'])).resolves.toEqual([])
  expect(logError).toHaveBeenCalledWith({ chatId: 'chat', error: String(error) }, 'cited file editors unreadable')
})
