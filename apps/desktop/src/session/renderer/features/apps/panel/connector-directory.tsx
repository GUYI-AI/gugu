import { useId, useState } from 'react';
import { observer } from 'mobx-react-lite';
import {
  directoryFields, directoryServer, type DirectoryEntry, type DirectoryField,
} from '@/components/connections/connector-directory';
import { ExternalLink } from '@/lib/icons';
import { messageForUser } from '@/lib/userFacingError';
import { useMcpLibrary } from '@renderer/features/mcp/components/use-mcp-library';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { toast } from '@renderer/lib/hooks/use-toast';
import { openWebLink } from '@renderer/lib/open-web-link';
import { useSurfaceModal } from '@renderer/lib/modal/modal-surface';
import { useLibraryHost } from '@renderer/features/library/library-host';
import { Button } from '@renderer/lib/ui/button';
import { Input } from '@renderer/lib/ui/input';
import { log } from '@renderer/utils/logger';
import type { LibraryMcpFailure } from '@shared/mcp-library';
import { ConnectorInstallNotice } from './connector-install-status';
import { connectorInstall, forgetConnectorInstall, installState, runConnectorInstall } from './connector-installs';
import { MarketAppIcon } from './market-app-icon';
import { MarketDetailCard, MarketDetailDialog, useMarketDetailConfirmation } from './market-detail-dialog';
import { MarketDevicePicker, useMarketDevicePicker } from './market-detail-devices';

export const DirectoryIcon = ({ entry }: { entry: DirectoryEntry }) => <MarketAppIcon name={entry.name} iconUrl={entry.icon} kept />;

/** Where an entry comes from: its GitHub repository with the star count, or else the vendor's own page. */
function entrySource(entry: DirectoryEntry) {
  return entry.repo
    ? { publisher: entry.repo, url: `https://github.com/${entry.repo}`, link: 'apps.directory.viewOnGitHub' as const, stars: [entry.stars] }
    : { publisher: new URL(entry.homepage!).hostname, url: entry.homepage!, link: 'apps.directory.viewWebsite' as const, stars: [] };
}

export function DirectoryDetail({ entry, onClose }: { entry: DirectoryEntry; onClose: () => void }) {
  const titleId = useId();
  return (
    <MarketDetailDialog onClose={onClose} titleId={titleId}>
      <DirectoryCard entry={entry} titleId={titleId} />
    </MarketDetailDialog>
  );
}

const SHORT_LICENSE: Record<string, string> = {
  'MIT License': 'MIT',
  'Apache License 2.0': 'Apache-2.0',
  'GNU Affero General Public License v3.0': 'AGPL-3.0',
  'GNU General Public License v3.0': 'GPL-3.0',
  'BSD 3-Clause "New" or "Revised" License': 'BSD-3',
  'Mozilla Public License 2.0': 'MPL-2.0',
};

const DirectoryCard = observer(function DirectoryCard({ entry, titleId }: { entry: DirectoryEntry; titleId: string }) {
  const { translate, locale } = useSessionMessages();
  const library = useMcpLibrary();
  const confirm = useMarketDetailConfirmation();
  const fieldId = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const [asked, setAsked] = useState(false);
  const [adding, setAdding] = useState(false);
  const host = useLibraryHost();
  const showSignIn = useSurfaceModal('directorySignInModal');
  const connected = library.servers?.find((server) => server.name === entry.server);
  const added = !!connected;
  const expired = !!connected?.auth && connected.check?.status === 'needs-login';
  // Added another way since (another computer's copy, pasted JSON): an old failure no longer says anything.
  const { installing, stopped } = installState(added ? undefined : connectorInstall(host.key, entry.server));
  const fields = directoryFields(entry);
  const missing = (field: DirectoryField) => field.required && !values[field.key]?.trim();
  const complete = () => {
    setAsked(true);
    return !fields.some(missing);
  };
  const failed = (title: string, description?: string) => toast({ title, description, tier: 'error' });
  const reason = (failure: LibraryMcpFailure | undefined) => failure?.said
    ?? (failure?.kind === 'command-not-found' ? translate('apps.directory.commandNotFound', { command: failure.command ?? '' })
      : failure?.status ? translate('apps.directory.httpStatus', { status: failure.status })
        : failure?.kind === 'timeout' ? translate('apps.directory.timeout') : undefined);

  // A web sign-in asks first and opens the page from its own button; nothing is added until it succeeds.
  const signIn = () => {
    if (!complete()) return;
    showSignIn({ name: entry.name, server: connected ?? directoryServer(entry, values), host });
  };
  const add = async () => {
    if (!complete()) return;
    const server = directoryServer(entry, values);
    // A program that runs on this computer is installed: nothing is listed until it has started once, and how it
    // goes is said on the card, whether or not the card stays open.
    if (server.transport === 'stdio') {
      await runConnectorInstall(host.key, server.name, () => library.install(server), messageForUser);
      return;
    }
    setAdding(true);
    try {
      await library.add([server]);
      // Added is not yet working: a wrong key or a missing program shows here, while the person is looking.
      const check = await library.check(entry.server);
      if (check.status === 'needs-login') {
        // Turned away: nothing was connected. Take it back out, so what was typed can be corrected here.
        await library.remove(entry.server);
        failed(translate('apps.directory.notConnected', { name: entry.name }), translate('apps.directory.rejected'));
      } else if (check.status === 'failed') {
        // Kept: a first start can be slow, or want a program that is installed next.
        failed(translate('apps.directory.notConnecting', { name: entry.name }), reason(check.failure));
      }
    } catch (error) {
      log.error('Directory connector could not be added:', { id: entry.id, error: String(error) });
      failed(translate('mcpLibrary.saveFailed'), messageForUser(error));
    } finally {
      setAdding(false);
    }
  };
  const remove = async () => {
    if (!await confirm({
      title: translate('apps.directory.removeTitle', { name: entry.name }),
      description: translate('apps.directory.removeDescription'),
      confirmLabel: translate('apps.directory.remove'),
      variant: 'destructive',
    })) return;
    try {
      await library.remove(entry.server);
      forgetConnectorInstall(host.key, entry.server);
    } catch (error) {
      log.error('Directory connector could not be removed:', { id: entry.id, error: String(error) });
      failed(translate('apps.directory.removeFailed', { name: entry.name }), messageForUser(error));
    }
  };
  const picker = useMarketDevicePicker({
    itemKey: `directory:${entry.id}`,
    read: async ({ host }) => (await host.mcpLibrary.list()).some((server) => server.name === entry.server),
    describe: (present) => present
      ? { state: 'current', detail: translate('apps.directory.added') }
      : { state: 'available', detail: '', plan: true },
    install: async ({ host }) => {
      if (!complete()) return false;
      const server = directoryServer(entry, values);
      if (server.transport !== 'stdio') {
        await host.mcpLibrary.add([server]);
        return true;
      }
      const result = await host.mcpLibrary.install(server);
      // The picker says which computer it failed on; why goes to the log.
      if (result.status !== 'ok') throw new Error(JSON.stringify(result));
      return true;
    },
  });
  const action = () => {
    if (expired) return translate('apps.directory.reconnect');
    if (added) return translate(entry.login ? 'integrations.deviceConnected' : 'apps.directory.added');
    const idle = stopped ? 'apps.directory.retry' : 'integrations.connect';
    return translate(adding || installing ? 'apps.directory.connecting' : idle);
  };
  const source = entrySource(entry);
  const facts = [
    ...source.stars.map((stars) => ({ label: translate('apps.directory.stars'), value: new Intl.NumberFormat(locale, { notation: 'compact' }).format(stars) })),
    { label: translate('apps.directory.runsOn'), value: translate(entry.url ? 'apps.directory.theirServer' : 'apps.directory.thisComputer') },
    ...(entry.pushed ? [{ label: translate('apps.directory.updated'), value: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(entry.pushed)) }] : []),
    ...(entry.license && SHORT_LICENSE[entry.license] ? [{ label: translate('apps.directory.license'), value: SHORT_LICENSE[entry.license]! }] : []),
  ];

  return (
    <MarketDetailCard
      titleId={titleId}
      name={entry.name}
      publisher={source.publisher}
      icon={<DirectoryIcon entry={entry} />}
      subtitle={locale.startsWith('zh') ? entry.zh : entry.en}
      facts={facts}
      notice={expired ? <p className="text-sm text-destructive" role="status">{translate('apps.directory.signInExpiredDetail')}</p>
        : <ConnectorInstallNotice hostKey={host.key} server={entry.server} installing={installing} failure={stopped} />}
      onUninstall={added ? () => void remove() : undefined}
      actions={(
        <Button disabled={(added && !expired) || adding || installing || !library.hasData}
          onClick={() => (entry.login ? signIn() : void add())} data-testid="directory-connect">
          {action()}
        </Button>
      )}
      // A sign-in belongs to the computer it was made on, so it is not copied to the others.
      devices={entry.login ? undefined : <MarketDevicePicker {...picker} action="add" />}
    >
      {!added && fields.length > 0 && (
        <div className="space-y-3">
          {fields.map((field) => (
            <div key={field.key}>
              <label className="mb-1 block text-sm font-medium" htmlFor={fieldId + field.key}>
                {field.header ? translate('apps.directory.key') : field.key}
                {!field.required && <span className="ml-1 font-normal text-foreground-muted">{translate('apps.directory.optional')}</span>}
              </label>
              <Input
                id={fieldId + field.key}
                type={field.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                value={values[field.key] ?? ''}
                placeholder={field.header ? translate('apps.directory.pasteKey') : undefined}
                aria-invalid={(asked && missing(field)) || undefined}
                onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
              />
              {asked && missing(field) && <p role="alert" className="mt-1 text-xs text-destructive">{translate('apps.directory.fillFirst')}</p>}
            </div>
          ))}
        </div>
      )}
      <button type="button" className="inline-flex items-center gap-1 text-sm text-[var(--text-link)] hover:underline"
        onClick={() => openWebLink(source.url, 'app')}>
        {translate(source.link)}<ExternalLink className="size-3" aria-hidden />
      </button>
    </MarketDetailCard>
  );
});
