import { beforeEach, expect, it, vi } from 'vitest'
import { groupFileLink } from '@gugu/core/shared/ui/guguLink'
import { citeRecipientIds } from '../../../../apps/desktop/src/lib/files/citedFileEditors'

const { rpc, logError, single } = vi.hoisted(() => ({ rpc: vi.fn(), logError: vi.fn(), single: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { rpc } }))
vi.mock('../../../../apps/desktop/src/lib/log', async (original) => ({ ...await original<object>(), rendererLogger: () => ({ error: logError }) }))

const fileId = '213f2846-dc28-4bba-8566-21da62b2d731'
const citation = groupFileLink(fileId)

beforeEach(() => {
  vi.resetAllMocks()
  single.mockResolvedValue({ data: { created_by: 'creator', updated_by: 'editor' }, error: null })
  rpc.mockReturnValue({ select: () => ({ single }) })
})

it('reads each cited file once and addresses its creator and last editor among the other group members', async () => {
  const recipients = await citeRecipientIds('chat', `${citation} ${citation}`, 'sender', ['editor', 'sender', 'creator'])
  expect(recipients).toEqual(['creator', 'editor'])
  expect(rpc.mock.calls).toEqual([['workspace_get_as', { p_item_id: fileId, p_as_user_id: 'sender' }]])
  single.mockResolvedValue({ data: { created_by: 'creator', updated_by: 'sender' }, error: null })
  expect(await citeRecipientIds('chat', citation, 'sender', ['sender', 'creator'])).toEqual(['creator'])
})

it('reports a refused file read, with what the database said, and leaves the recipients empty', async () => {
  // supabase-js returns a PostgREST error as a plain object: logged by its fields, never as [object Object].
  single.mockResolvedValue({ data: null, error: { message: 'permission denied for function workspace_get_as', code: '42501', details: null, hint: null } })
  await expect(citeRecipientIds('chat', citation, 'sender', ['creator'])).resolves.toEqual([])
  expect(logError).toHaveBeenCalledWith({ chatId: 'chat', error: { message: 'permission denied for function workspace_get_as', code: '42501' } }, 'cited file editors unreadable')
})
