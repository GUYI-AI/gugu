import { useMemo, useRef, useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import {
  appCategory, APP_CATEGORIES, categoryLabel, connectedAppsCatalog, type CatalogApp,
} from '@/components/connections/connected-app-catalog';
import { connectorDirectory, directoryNeeds, offeredEntries, searchDirectory, type DirectoryEntry } from '@/components/connections/connector-directory';
import { refreshFailure, retryOf, useReplica, type Reading } from '@/lib/replica';
import type { LibraryMcpServer } from '@shared/mcp-library';
import { platform } from '@/platform';
import { useMcpLibrary } from '@renderer/features/mcp/components/use-mcp-library';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { DirectoryDetail, DirectoryIcon } from './connector-directory';
import { MarketRow } from './desktop-market-list';
import { MarketListingView, MarketPlace, type MarketListing } from './market-listing';
import { connectorInstall } from './connector-installs';
import { useLibraryHost } from '@renderer/features/library/library-host';

/** Directory rows drawn at a time: there are far more than a screen holds. */
const PAGE = 48;

export const connectorPlace = new MarketPlace();

type Row<T> = { app: T } | { entry: DirectoryEntry };
const categoryOf = (row: Row<CatalogApp>) => 'app' in row ? appCategory(row.app)
  : Object.hasOwn(APP_CATEGORIES, row.entry.category) ? row.entry.category : 'other';

/** The built-ins connected when the market was opened: they come first, and one connected since stays where it is. */
function useConnectedAtOpen(apps: readonly CatalogApp[]) {
  const seen = useRef(new Map<string, boolean>()).current;
  for (const app of apps) if (app.state !== 'checking' && !seen.has(app.id)) seen.set(app.id, app.state === 'connected');
  return (app: CatalogApp) => Number(seen.get(app.id) ?? false);
}

type ConnectorMarketProps<T extends CatalogApp> = {
  apps: readonly T[];
  open: (id: string) => void;
  icon: (app: T, size: number) => ReactNode;
};
const NONE: DirectoryEntry[] = [];
const NO_DIRECTORY: Reading<DirectoryEntry[]> = { state: 'value', value: NONE, stale: false, error: null };

/** The connector market where `connectorPlace` is: the built-ins, then the directory shipped with the app. */
function CatalogView<T extends CatalogApp>({ apps, open, icon, directory = NO_DIRECTORY, servers }: ConnectorMarketProps<T> & {
  directory?: Reading<DirectoryEntry[]>;
  /** What this computer already has. */
  servers?: readonly LibraryMcpServer[] | null;
}) {
  const { translate, locale } = useSessionMessages();
  const host = useLibraryHost();
  const added = new Map(servers?.map((server) => [server.name, server]));
  const [entry, setEntry] = useState<DirectoryEntry | null>(null);
  const entries = directory.state === 'value' ? directory.value : NONE;
  const offered = useMemo(() => offeredEntries(entries, apps), [entries, apps]);
  const reading = directory.state === 'unknown';
  const connectedAtOpen = useConnectedAtOpen(apps);

  const builtins = connectedAppsCatalog(apps, { tab: 'all', query: '', category: null }, locale);
  const everything: Row<T>[] = [...builtins.results.map((app) => ({ app })), ...offered.map((item) => ({ entry: item }))];
  // The built-ins' categories in their order, then what only the directory has; "Other" stays last.
  const ids = [...new Set([...builtins.categories.map(({ id }) => id), ...everything.map(categoryOf)])]
    .sort((a, b) => Number(a === 'other') - Number(b === 'other'));
  // No numbers until the directory is here: a small number first would jump.
  const count = (rows: number) => reading ? undefined : rows;
  const choices = [
    { value: 'all', label: translate('apps.marketCategoryAll'), count: count(everything.length) },
    ...ids.map((id) => ({ value: id, label: categoryLabel(id, locale), count: count(everything.filter((row) => categoryOf(row) === id).length) })),
  ];

  const words = connectorPlace.query.trim();
  const key = words ? `search:${words}` : connectorPlace.category;
  const matching: Row<T>[] = words
    ? [...connectedAppsCatalog(apps, { tab: 'all', query: words, category: null }, locale).results.map((app) => ({ app })),
        ...searchDirectory(offered, words).map((item) => ({ entry: item }))]
    : key === 'all' ? everything : everything.filter((row) => categoryOf(row) === key);
  const connectedFirst = matching.flatMap((row) => 'app' in row ? [row] : []).sort((a, b) => connectedAtOpen(b.app) - connectedAtOpen(a.app));
  const listed = [...connectedFirst, ...matching.slice(connectedFirst.length)];
  const shown = connectorPlace.pagesOf(key) * PAGE;
  const listing: MarketListing<Row<T>> = {
    key, words, rows: listed.length || !reading ? listed.slice(0, shown) : null, ready: !reading,
    failure: refreshFailure(directory) && { text: translate('apps.connectorDirectoryUnavailable'), retry: retryOf(directory) },
    rest: reading ? 'loading' : listed.length > shown ? 'more' : null,
  };

  const status = (item: DirectoryEntry) => {
    const server = added.get(item.server);
    const install = connectorInstall(host.key, item.server);
    if (install) return translate(install.running ? 'apps.directory.connecting' : 'apps.directory.connectFailed');
    if (!server) {
      const need = directoryNeeds(item);
      return need && translate(need === 'key' ? 'apps.directory.needsKey' : 'apps.directory.needsConfig');
    }
    if (!server.auth) return translate('apps.directory.added');
    return translate(server.check?.status === 'needs-login' ? 'apps.directory.signInExpired' : 'integrations.deviceConnected');
  };
  return (
    <>
      <MarketListingView place={connectorPlace} listing={listing} choices={choices} name="connector-market"
        title={translate('apps.tabConnectors')} empty={translate('apps.noConnectors')}
        row={(row) => 'app' in row ? (
          <MarketRow
            key={row.app.id}
            testId={`connector-market-card-${row.app.id}`}
            name={row.app.name}
            description={row.app.description}
            detail={categoryLabel(categoryOf(row), locale)}
            icon={icon(row.app, 36)}
            status={row.app.state === 'connected' ? translate('integrations.deviceConnected') : undefined}
            onOpen={() => open(row.app.id)}
          />
        ) : (
          <MarketRow
            key={row.entry.id}
            testId={`connector-directory-card-${row.entry.server}`}
            name={row.entry.name}
            description={locale.startsWith('zh') ? row.entry.zh : row.entry.en}
            detail={categoryLabel(categoryOf(row), locale)}
            icon={<DirectoryIcon entry={row.entry} />}
            status={status(row.entry)}
            statusFailed={connectorInstall(host.key, row.entry.server)?.running === false}
            onOpen={() => setEntry(row.entry)}
          />
        )} />
      {entry && <DirectoryDetail entry={entry} onClose={() => setEntry(null)} />}
    </>
  );
}

// The rows read installs under way.
const Catalog = observer(CatalogView) as typeof CatalogView;

function WithDirectory<T extends CatalogApp>(props: ConnectorMarketProps<T>) {
  return <Catalog {...props} directory={useReplica(connectorDirectory, [])} servers={useMcpLibrary().servers} />;
}

/** A directory entry runs from the computer's own connector list, so a browser is offered the built-ins only. */
function Market<T extends CatalogApp>(props: ConnectorMarketProps<T>) {
  return platform.capabilities.agentRuntime ? <WithDirectory {...props} /> : <Catalog {...props} />;
}

export const ConnectorMarketCatalog = observer(Market) as typeof Market;
