import { SettingsRow } from '@/components/settings/SettingsPrimitives';
import { useReplica } from '@/lib/replica';
import { messageForUser } from '@/lib/userFacingError';
import { useLibraryHost } from '@renderer/features/library/library-host';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { managedVersions } from './managed-versions-model';

/** `0.177.4-official-<fingerprint>` → `v0.177.4`: the distribution suffix is an install-directory key, not a version. */
export const displayVersion = (version: string) => `v${version.replace(/^v/, '').replace(/-[a-z]+-[0-9a-f]{32}$/, '')}`;

/**
 * Old versions are removed automatically after every upgrade and at launch. The row exists only while a running session
 * still uses one, which the next launch removes, or while the reading fails: then nothing could be checked, so the
 * cleanup removed nothing, and the row says so with the reason.
 */
export function ManagedVersionsRow({ agentId }: { agentId: string }) {
  const host = useLibraryHost();
  const deviceId = host.remote?.deviceId ?? null;
  const { translate } = useSessionMessages();
  const reading = useReplica(managedVersions, [deviceId, agentId], { read: host.remote?.online !== false });
  if (reading.state === 'unknown') return null;
  if (reading.error) {
    return <SettingsRow title={translate('agentsPage.oldVersions')} data-testid="managed-old-versions"
      description={<>{translate('agentsPage.oldVersionsUnchecked')}<span className="block">{messageForUser(reading.error)}</span></>} />;
  }
  if (reading.state !== 'value' || reading.value.inUse.length === 0) return null;
  const { inUse } = reading.value;
  return <SettingsRow title={translate('agentsPage.oldVersions')} data-testid="managed-old-versions"
    description={<ul className="space-y-1">{inUse.map(version => <li key={version}>
      {translate('agentsPage.oldVersionsInUse', { version: displayVersion(version) })}
    </li>)}</ul>} />;
}

