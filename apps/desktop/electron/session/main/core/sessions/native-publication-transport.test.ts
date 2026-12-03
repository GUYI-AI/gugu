import { expect, it, vi } from 'vitest';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../../../supabase', () => ({ makeChatClient: () => ({ rpc }) }));
vi.mock('../../../../sessionpage/sessionpage-session-agent', () => ({ localAgentForSession: async () => ({ gugu_user_id: 'agent-a' }) }));
vi.mock('@gugu/core/cloud/deviceRuntime', () => ({ readCachedDeviceId: async () => 'device-a' }));
import { createNativePublicationTransport } from '../../../../sessionpage/native-publication-transport';

it('preserves the RPC denial code and reason while retaining its diagnostic message', async () => {
  const error = { code: '42501', message: 'native_conversation_publication_denied' };
  rpc.mockResolvedValue({ data: null, error });
  const transport = createNativePublicationTransport({ getAuth: async () => ({ userId: 'owner-a', accessToken: 'fixture', refreshToken: 'fixture' }),
    resolveDeviceId: async () => 'device-a', ensureAgentAddress: async () => ({ chatId: 'dm-a', agentUserId: 'agent-a' }), env: {} });
  await expect(transport.publish({ id: 'publication-a', order: 1, sessionId: 's', projectId: 'p', ownerUserId: 'owner-a', deviceId: 'device-a',
    agentUserId: 'agent-a', chatId: 'dm-a', occurredAt: '2026-12-03T00:00:00Z' })).rejects.toMatchObject({ ...error, reason: error.message,
    message: 'Native personal-message publication failed: native_conversation_publication_denied' });
});
