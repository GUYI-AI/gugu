import type { ExtensionSkill } from '@gugu/session-core/agents/plugins';
import { integrationCredentialStore } from '../integration-credential-store-instance';
import { connectedCliSkills } from './cli-integrations';

/** #7210 The skills of the official CLIs this device holds credentials for: what every session is given. */
export function storedCliSkills(onProblem: (message: string) => void): Promise<ExtensionSkill[]> {
  return connectedCliSkills((integrationId) => integrationCredentialStore.isConfigured(integrationId), onProblem);
}
