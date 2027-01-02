// @vitest-environment jsdom
/** The server's refusal to open an agent's private chat keeps its name to the screen, where the one table words it. */
import { describe, expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/supabase', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/supabase')>(), chatDb: { rpc },
}))

import { chatService } from '../../../../apps/desktop/src/lib/chat'
import { messageForUser, serverDenial } from '../../../../apps/desktop/src/lib/account/userFacingError'
import { translateSessionMessage } from '../../../../apps/desktop/src/session/renderer/localization/locale-store'

describe('a refused private chat with an agent', () => {
  it('carries the server\'s hint, and is said in the table\'s words', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'Cannot open a DM with an agent you do not own; use the shared group', hint: 'dm_agent_not_open' } })
    const refused = await chatService.getOrCreateDM('me', 'their-agent').catch((error: unknown) => error)
    expect(serverDenial(refused)).toBe('dm_agent_not_open')
    expect(messageForUser(refused)).toBe(translateSessionMessage('agentDm.notOpen'))
  })
})
