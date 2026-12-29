import { pluginRegistry } from '@gugu/session-plugins/agents';
import { agentHomeOperationSchema } from '@gugu/session-core/workspace-server/agent-config';
import { reimportTerminalAgentHome } from './agent-home-cli-import';
import { defaultAgentHomeGroups, importHarnessHome, managedAgentHome, scanAgentHomes } from './agent-homes';

/** The local server CLI uses the same account process and importer as the client. */
export async function answerAgentHomeCall(payload: unknown) {
  const request = agentHomeOperationSchema.safeParse(payload);
  if (!request.success) return { error: { code: 'invalid_agent_home_command', message: 'Invalid agent home command' } };
  const operation = request.data;
  if (operation.action === 'status') {
    const { readAgentAuthStatus } = await import('@main/core/agent-config/runtime-process/host');
    const homes = await scanAgentHomes(pluginRegistry.getAll().map((plugin) => plugin.metadata.id));
    const result = await Promise.all(homes.map(async ({ providerId, userRoot, needsImport, importedAt, groups }) => {
      const auth = needsImport ? null : await readAgentAuthStatus(providerId).catch(() => null);
      return { providerId, userRoot, hasMarker: !needsImport, importedAt, groups,
        signIn: auth?.kind === 'authenticated' ? 'signed-in' : auth?.kind === 'unauthenticated' ? 'signed-out' : 'unknown' };
    }));
    return { result };
  }
  const home = managedAgentHome(operation.providerId);
  if (!home) return { error: { code: 'unsupported_agent_home', message: 'This agent type has no managed configuration root' } };
  const groups = operation.action === 'skip' ? [] : operation.groups ?? defaultAgentHomeGroups(home.importGroups);
  if (operation.action === 'import') {
    const repeated = await reimportTerminalAgentHome(home, groups);
    if (repeated) return repeated;
  }
  const result = await importHarnessHome(operation.providerId, groups, operation.action === 'skip');
  return { result: { providerId: operation.providerId, hasMarker: true, issues: result.issues } };
}
