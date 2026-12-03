import { LocalDeviceIdUnreadableError, readCachedDeviceId, type LocalDeviceIdResolver } from '@gugu/core/cloud/deviceRuntime';
import { SessionInputAdmissionError } from '@gugu/core/shared/sessionInputAdmission';
import { localAgentForSession } from './sessionpage-session-agent';
import { makeChatClient } from '../supabase';
import type { SessionpageIdentityAuthSnapshot } from './sessionpage-identity-host';
import type { NativePublication, NativePublicationContext } from '../session/main/core/sessions/native-publication-journal';

/** The publication receipt as the server returns it: every field is checked before use. */
interface PublicationReceipt { chat_id?: unknown; already?: unknown; account_revision?: unknown }

export function createNativePublicationTransport(deps: {
  getAuth(): Promise<SessionpageIdentityAuthSnapshot | null>;
  resolveDeviceId: LocalDeviceIdResolver;
  ensureAgentAddress(input: { sessionId: string; projectId: string }): Promise<{ chatId: string; agentUserId: string }>;
  env: NodeJS.ProcessEnv;
}) {
  const context = async (sessionId: string): Promise<NativePublicationContext | null> => {
    const auth = await deps.getAuth();
    if (!auth) return null;
    // Admission must work offline for an already registered device. This owner/tier-scoped cache
    // preserves its actual identity; publication still revalidates that identity on the server.
    const deviceId = await readCachedDeviceId(deps.env, auth.userId).catch(async (error: unknown) => {
      if (!String(error).includes('device.json missing')) throw error;
      try {
        return await deps.resolveDeviceId({ reportUnreadable: true });
      } catch (error) {
        if (error instanceof LocalDeviceIdUnreadableError) {
          throw new SessionInputAdmissionError(error.message, 'rejected', error.code);
        }
        throw error;
      }
    });
    if (!deviceId) throw new Error('Native personal-message device is unavailable');
    const agent = await localAgentForSession(sessionId, deps.env, auth.userId);
    if ((await deps.getAuth())?.userId !== auth.userId) throw new Error('Native publication account changed during admission');
    return { ownerUserId: auth.userId, deviceId, ...(agent?.gugu_user_id ? { agentUserId: agent.gugu_user_id } : {}) };
  };
  const requireContext = async (entry: NativePublication) => {
    const current = await context(entry.sessionId);
    if (!current || current.ownerUserId !== entry.ownerUserId || current.deviceId !== entry.deviceId
      || entry.agentUserId && current.agentUserId !== entry.agentUserId) throw new Error('Native publication owner or binding changed');
  };
  return {
    context,
    async historyFloor(sessionId: string): Promise<string | null> {
      const auth = await deps.getAuth();
      if (!auth) return null;
      const agent = await localAgentForSession(sessionId, deps.env, auth.userId);
      const chatId = agent?.cache?.sessionpage_direct_chat_id;
      if (typeof chatId !== 'string' || !chatId) return null;
      const { data, error }: { data: unknown; error: { message: string } | null } = await makeChatClient(auth.accessToken).rpc('list_conversation_memberships', { p_chat_ids: [chatId] });
      if (error) throw new Error(`Native conversation history state failed: ${error.message}`);
      const own = (data as Array<{ chat_id: string; user_id: string; conversation_cleared_at?: string | null }> | null)
        ?.find(row => row.chat_id === chatId && row.user_id === auth.userId);
      if (!own || !('conversation_cleared_at' in own)) throw new Error('Native conversation history state was not confirmed');
      const floor = own.conversation_cleared_at;
      if (floor != null && (typeof floor !== 'string' || !Number.isFinite(Date.parse(floor)))) throw new Error('Invalid native conversation history floor');
      if ((await deps.getAuth())?.userId !== auth.userId) throw new Error('Native history account changed while reading');
      return floor ?? null;
    },
    async address(entry: NativePublication) {
      await requireContext(entry);
      const address = await deps.ensureAgentAddress(entry);
      await requireContext({ ...entry, ...address });
      return address;
    },
    async publish(entry: NativePublication & { chatId: string; agentUserId: string }) {
      await requireContext(entry);
      const auth = await deps.getAuth();
      if (auth?.userId !== entry.ownerUserId) throw new Error('Native publication account changed before publishing');
      const { data, error }: { data: PublicationReceipt | null; error: { code: string; message: string } | null } = await makeChatClient(auth.accessToken).rpc('publish_native_conversation_message', {
        p_device_id: entry.deviceId, p_agent_user_id: entry.agentUserId, p_session_id: entry.sessionId,
        p_message_id: entry.id, p_chat_id: entry.chatId, p_occurred_at: entry.occurredAt,
      });
      if (error) throw Object.assign(new Error(`Native personal-message publication failed: ${error.message}`), { code: error.code, reason: error.message });
      if (!data || data.chat_id !== entry.chatId || typeof data.already !== 'boolean'
        || typeof data.account_revision !== 'string' || !/^(0|[1-9][0-9]*)$/.test(data.account_revision)) throw new Error('Invalid native publication receipt');
      return { accountRevision: data.account_revision as string, already: data.already as boolean };
    },
  };
}
