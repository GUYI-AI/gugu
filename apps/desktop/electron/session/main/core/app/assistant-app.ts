import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase';
import { userIdFromSupabaseAccessToken } from '@gugu/core';
import { ASSISTANT_BINDING_ARGS, ASSISTANT_BINDING_RPC, pickAssistant } from '@gugu/core/shared/assistantProvision';
import { listAgentsForExtension } from '@main/core/extensions/extension-agents';
import { currentAccountAccessToken } from '@main/core/extensions/account-token';
import { messageAgentFromHostApp, AppSendError } from '@main/core/extensions/extension-send';
import { ASSISTANT_PANEL_APP } from '@shared/extensions/assistant-app';

async function account() {
  const token = await currentAccountAccessToken();
  const ownerId = token ? userIdFromSupabaseAccessToken(token) : null;
  if (!token || !ownerId) throw new AppSendError('failed', 'Not signed in');
  return { token, ownerId };
}

/** Native first-party App host, using the same verbs and delivery as an extension page.
 * Its only message recipient is this account's personal assistant, never a task Agent.
 */
export async function callAssistantApp(verb: string, input: unknown, expectedOwnerId?: string | null): Promise<unknown> {
  const { token, ownerId } = await account();
  if (expectedOwnerId && ownerId !== expectedOwnerId) throw new AppSendError('denied', 'Account changed');
  const args = input as Record<string, unknown> | null;
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new AppSendError('invalid', 'App arguments must be an object');
  if (!expectedOwnerId && verb === 'dispatch') {
    throw new AppSendError('denied', 'The App view is not bound to an account');
  }
  if (verb === 'dispatch' || verb === 'listAgents') {
    const client = createGuguSupabaseClient({ schema: 'identity', headers: { Authorization: `Bearer ${token}` } });
    const { data, error } = await client.rpc(ASSISTANT_BINDING_RPC, ASSISTANT_BINDING_ARGS);
    if (error) throw new AppSendError('failed', 'Could not verify the personal assistant');
    const personal = pickAssistant(data);
    if ((await account()).ownerId !== ownerId) throw new AppSendError('denied', 'Account changed');
    if (verb === 'listAgents') {
      if (!personal) return { agents: [], unreached: [] };
      const listed = await listAgentsForExtension({ scope: 'all-machines', extensionId: ASSISTANT_PANEL_APP.extensionId });
      if ((await account()).ownerId !== ownerId) throw new AppSendError('denied', 'Account changed');
      const agents = listed.agents.filter(agent => agent.agentId === `user:${personal.agentId}`);
      if (!agents.length) throw new AppSendError('failed', 'The personal assistant is not addressable on its device');
      return { agents, unreached: listed.unreached };
    }
    if (args.delivery !== 'defer' || args.key !== undefined || args.draft !== undefined || args.refs !== undefined) {
      throw new AppSendError('invalid', 'Assistant state messages are dispatched with delivery defer, no key, draft or refs');
    }
    const agentId = String((args.to as { agent?: unknown } | null)?.agent ?? '').replace(/^user:/, '');
    if (personal?.agentId !== agentId) throw new AppSendError('denied', 'This App only messages your personal assistant');
    if ((await account()).ownerId !== ownerId) throw new AppSendError('denied', 'Account changed');
    const receipt = await messageAgentFromHostApp(ASSISTANT_PANEL_APP, 'all-machines', { agentId: `user:${agentId}`, text: args.text, delivery: 'defer' });
    return { to: { agent: `user:${agentId}` }, ...receipt };
  }
  throw new AppSendError('denied', 'This verb is not offered by the assistant App');
}
