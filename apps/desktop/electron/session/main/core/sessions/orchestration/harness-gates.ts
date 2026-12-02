import { localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import {
  resolveSessionpageSessionIntegration,
  type AgentProviderId,
} from '@gugu/session-plugins/agents';
import { childHarnessDefault } from '../child-harness-default';
import { HarnessNotInstalledError } from '../impl/resolve-agent-executable';
import {
  assertLocalHarnessLaunchable,
  listLocalHarnesses,
} from '../../agents/session-discovery';
import { listPlugins, toAgentProviderId } from '../../agents/plugin-registry';

// A missing child override or one matching the caller leaves the inherited harness in place.
// Existing sessions must still be able to spawn even if their own harness has since left the public list. Only revalidate an explicit new choice.
export async function callerChildHarnessDefault(callerSessionId: string, callerHarness: string | null): Promise<string | undefined> {
  const identity = await localAgentForSession(callerSessionId, process.env);
  const configured = identity?.gugu_user_id ? await childHarnessDefault(identity.gugu_user_id) : undefined;
  return configured && configured !== callerHarness ? configured : undefined;
}

// Explicit harness choices use the same gate as session_list_harnesses.
export function assertOfferedHarness(harnessId: string): AgentProviderId {
  const provider = toAgentProviderId(harnessId);
  if (listPlugins().some(plugin => plugin.metadata.id === harnessId)) return provider;
  throw new Error(`harness '${harnessId}' is not offered on this host; pick one from session_list_harnesses`);
}

// Check the provider's message transport and launchability before writing a session row.
// The provider/surface registry must permit delivery before a row is written, or the new task could never receive its delegation.
export async function assertSpawnableSurface(provider: AgentProviderId, transport: SessionRuntime): Promise<void> {
  const integration = resolveSessionpageSessionIntegration(provider, transport === 'acp' ? 'acp' : 'tui');
  if (integration.messageTransport === 'none') {
    throw new Error(`provider ${provider} does not support session messages on ${transport} sessions`);
  }
  // Before writing a session row, use the same startup gate as session_list_harnesses. A later failure would give callers an ID that only returns “not a session”.
  try {
    await assertLocalHarnessLaunchable(provider, transport);
  } catch (error) {
    if (!(error instanceof HarnessNotInstalledError)) throw error;
    // A person installs the missing harness; give them the available alternatives.
    throw new Error(`${error.message}\n${await missingHarnessWayOut(provider)}`, { cause: error });
  }
}

/** The refusal's way out for a harness this machine does not have: what is installed here, and how to install it. */
async function missingHarnessWayOut(provider: AgentProviderId): Promise<string> {
  const harnesses = await listLocalHarnesses();
  const name = harnesses.find((harness) => harness.id === provider)?.name ?? provider;
  const usable = harnesses.filter((harness) => harness.spawnable && harness.id !== provider).map((harness) => harness.id);
  return [
    usable.length ? `Installed here and spawnable instead: ${usable.join(', ')}.` : 'No other harness is spawnable on this machine.',
    `session_spawn does not install harnesses: a person installs ${name} on this machine in Gugu → Library → Agents → ${name} → Install`
      + ' (a Gugu-managed download, usually a few minutes), then retries.',
  ].join('\n');
}
