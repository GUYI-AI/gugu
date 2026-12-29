import { Progress } from '@/components/ui/Progress';
import { ExternalLink } from '@/lib/icons';
import { ofMachine, replica, useReplica } from '@/lib/replica';
import { libraryHostOf } from '@renderer/features/library/library-host';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { openWebLink } from '@renderer/lib/open-web-link';
import type { LibraryMcpFailure, LibraryMcpInstallProgress } from '@shared/mcp-library';
import type { ConnectorInstallFailure } from './connector-installs';

const installProgress = replica({
  name: 'connectorInstallProgress',
  ...ofMachine,
  read: (_owner: string, hostKey: string, server: string): Promise<LibraryMcpInstallProgress | null> =>
    libraryHostOf(hostKey).mcpLibrary.installProgress(server),
  refreshEvery: 750,
  keep: 0,
});

const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

/** The card's line about an install: how far it is, or where it stopped. */
export function ConnectorInstallNotice({ hostKey, server, installing, failure }: {
  hostKey: string; server: string; installing: boolean; failure: ConnectorInstallFailure | null;
}) {
  if (installing) return <ConnectorInstallProgress hostKey={hostKey} server={server} />;
  return failure ? <ConnectorInstallError failure={failure} /> : null;
}

/** What an install under way is doing. The bar has a length only while the download says how much there is. */
function ConnectorInstallProgress({ hostKey, server }: { hostKey: string; server: string }) {
  const { translate } = useSessionMessages();
  const reading = useReplica(installProgress, [hostKey, server]);
  const progress = reading.state === 'value' && !reading.error ? reading.value : null;
  const download = progress?.step === 'runtime' && progress.totalBytes ? progress : null;
  // No step yet: it is still looking for the person's own program, and neither line would be true.
  const label = !progress ? '' : progress.step === 'runtime'
    ? [translate('apps.directory.downloadingRuntime'),
      download && translate('apps.directory.downloadedBytes', { received: mb(download.receivedBytes ?? 0), total: mb(download.totalBytes!) })]
      .filter(Boolean).join(' · ')
    : translate(progress.step === 'setup' ? 'apps.directory.settingUpRuntime' : 'apps.directory.starting');
  return (
    <div className="grid gap-2 text-sm leading-6 text-foreground-muted" role="status" data-testid="directory-install-progress">
      <Progress label={label || translate('apps.directory.connecting')} value={download ? Math.min((download.receivedBytes ?? 0) / download.totalBytes! * 100, 100) : null} />
      <span>{label || '\u00a0'}</span>
    </div>
  );
}

const DOCKER_DOWNLOAD = 'https://www.docker.com/products/docker-desktop/';
const NETWORK = /timed? ?out|abort|network|econn|enotfound|eai_again|resolve|connect|tls|certificate|sending request|http status|download/i;

/** Which step stopped, and why, where the button that retries is. */
function ConnectorInstallError({ failure }: { failure: ConnectorInstallFailure }) {
  const { translate } = useSessionMessages();
  if (failure.status === 'needs-docker') {
    return (
      <p className="text-sm" role="alert">
        {translate(failure.installed ? 'apps.directory.openDocker' : 'apps.directory.needsDocker')}
        {!failure.installed && (
          <button type="button" className="ml-2 inline-flex items-center gap-1 text-[var(--text-link)] hover:underline"
            onClick={() => openWebLink(DOCKER_DOWNLOAD, 'app')}>
            {translate('apps.directory.getDocker')}<ExternalLink className="size-3" aria-hidden />
          </button>
        )}
      </p>
    );
  }
  if (failure.status === 'runtime-failed') {
    const key = NETWORK.test(failure.error) ? 'apps.directory.networkLost' : 'apps.directory.runtimeFailed';
    return <p className="text-sm text-destructive" role="alert">{translate(key)}</p>;
  }
  const said = (why: LibraryMcpFailure | undefined) => why?.said
    ?? (why?.kind === 'command-not-found' ? translate('apps.directory.commandNotFound', { command: why.command ?? '' })
      : why?.kind === 'timeout' ? translate('apps.directory.timeout') : undefined);
  const detail = failure.status === 'rejected' ? translate('apps.directory.rejected')
    : failure.status === 'error' ? failure.message : said(failure.failure);
  return (
    <div role="alert">
      <p className="text-sm text-destructive">{translate('apps.directory.startFailed')}</p>
      <p className="mt-1 line-clamp-2 break-words text-xs leading-5 text-foreground-muted">{detail ?? translate('apps.directory.noReason')}</p>
    </div>
  );
}
