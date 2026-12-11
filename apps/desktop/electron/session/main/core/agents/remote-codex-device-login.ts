import { composeAgentSpawnEnv } from '@gugu/session-core/agents/agent-run-context';
import { runPrivateCodexDeviceLogin } from '@gugu/session-plugins/agents/codex-auth';
import { events } from '@main/lib/events';
import { subscriptionSignInSavedChannel } from '@shared/core/sessions/subscriptionSwitchEvents';
import { resolveLocalAgentRunContext } from './agent-run-context';
import { beginCodexAccountLogin, completeCodexAccountLogin, discardPendingCodexDeviceLogin } from './harness-connections';

/** Add a signed-in connection using the existing private draft; never switch or interrupt current sessions. */
export async function runRemoteCodexDeviceLogin(
  input: Parameters<typeof runPrivateCodexDeviceLogin>[1] & { isAuthorized: () => Promise<boolean> },
): Promise<{ email: unknown }> {
  const current = async () => {
    if (input.signal.aborted || !await input.isAuthorized() || input.signal.aborted) throw new Error('codex_device_sign_in_unavailable');
  };
  await current();
  const draft = await beginCodexAccountLogin({ providerId: 'codex', kind: 'account' });
  try {
    const context = await resolveLocalAgentRunContext('codex', { role: 'primary', connectionId: draft.id, forLogin: true });
    if (context.cli.kind !== 'resolved' || context.connectionId !== draft.id) throw new Error('codex_device_sign_in_unavailable');
    await current();
    const account = await runPrivateCodexDeviceLogin({ cli: context.cli.path, env: composeAgentSpawnEnv(context) }, input);
    await current();
    if (typeof account.email !== 'string' || account.email.length > 254 || !/^[^\p{C}\s@]+@[^\p{C}\s@]+\.[^\p{C}\s@]+$/u.test(account.email)) throw new Error('codex_device_sign_in_unavailable');
    if (!await completeCodexAccountLogin(draft.id, current)) throw new Error('codex_device_sign_in_unavailable');
    events.emit(subscriptionSignInSavedChannel, { providerId: 'codex' });
    return account;
  } finally {
    // No effects on existing connections. A successful completion removes the draft from this map.
    await discardPendingCodexDeviceLogin(draft.id);
  }
}
