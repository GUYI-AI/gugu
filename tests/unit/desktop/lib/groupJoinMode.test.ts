// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/supabase', async original => ({
  ...await original<object>(), chatDb: { rpc }, getCurrentAuthUserId: async () => 'owner',
}))

import { chatService } from '../../../../apps/desktop/src/lib/chat'

const info = (join_mode: string, team_group: boolean) => ({ data: { id: 'group', name: 'g', status: 'active', join_mode, team_group,
  my_role: 'owner', can_manage: true, can_dissolve: true, can_archive_topic: false }, error: null })

describe('the joining mode of a team group', () => {
  beforeEach(() => { rpc.mockReset() })

  it('writes the team mode and reads it back', async () => {
    rpc.mockResolvedValue(info('team', true))
    await expect(chatService.updateGroupChatSettings('group', { join_mode: 'team' }))
      .resolves.toMatchObject({ join_mode: 'team', team_group: true })
    expect(rpc).toHaveBeenCalledWith('update_group_as', { p_chat_id: 'group', p_changes: { join_mode: 'team' }, p_as_user_id: 'owner' })
  })

  it('reads a group as nobody\'s team group unless the server says so', async () => {
    rpc.mockResolvedValue(info('approval', false))
    await expect(chatService.getGroupChatSettings('group')).resolves.toMatchObject({ join_mode: 'approval', team_group: false })
  })
})
