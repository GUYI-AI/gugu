import { useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import {
  appCategory, APP_CATEGORIES, categoryLabel, connectedAppsCatalog, type AppCategoryId, type CatalogApp,
} from '@/components/connections/connected-app-catalog';
import { connectorDirectory, directoryNeeds, searchDirectory, type DirectoryEntry } from '@/components/connections/connector-directory';
import { useReplica } from '@/lib/replica';
import type { LibraryMcpServer } from '@shared/mcp-library';
import { platform } from '@/platform';
import { useMcpLibrary } from '@renderer/features/mcp/components/use-mcp-library';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useMoreOnScroll } from '../skill-market/skill-market';
import { ShelfSkeleton } from './app-skeletons';
import { DirectoryDetail, DirectoryIcon } from './connector-directory';
import { MarketRow, MarketCategoryBar, MarketList } from './desktop-market-list';
import { connectorInstall } from './connector-installs';
import { useLibraryHost } from '@renderer/features/library/library-host';

/** Directory rows drawn at a time: there are far more than a screen holds. */
const PAGE = 48;

type ConnectorMarketProps<T extends CatalogApp> = {
  apps: readonly T[];
  query: string;
  open: (id: string) => void;
  icon: (app: T, size: number) => ReactNode;
};

/** The directory's entries and which of them this computer already has; absent where there is no computer to add one to. */
type DirectoryShelf = { entries: readonly DirectoryEntry[]; state: 'unknown' | 'value' | 'error'; added: ReadonlyMap<string, LibraryMcpServer> };
const NO_DIRECTORY: DirectoryShelf = { entries: [], state: 'value', added: new Map() };

function CatalogView<T extends CatalogApp>({
  apps, query, open, icon, shelf,
}: ConnectorMarketProps<T> & { shelf: DirectoryShelf }) {
  const { translate, locale } = useSessionMessages();
  const host = useLibraryHost();
  const [category, setCategory] = useState<AppCategoryId | 'all'>('all');
  const builtin = connectedAppsCatalog(apps, { tab: 'all', query, category: null }, locale);
  const [entry, setEntry] = useState<DirectoryEntry | null>(null);
  const found = searchDirectory(shelf.entries, query, apps);
  const categoryOf = (item: DirectoryEntry) => Object.hasOwn(APP_CATEGORIES, item.category) ? item.category : 'other';
  // The built-ins' categories in their order, then what only the directory has; "Other" stays last.
  const ids = [...new Set([...builtin.categories.map(({ id }) => id), ...found.map(categoryOf)])]
    .sort((a, b) => Number(a === 'other') - Number(b === 'other'));
  const count = (id: AppCategoryId) => builtin.results.filter((app) => appCategory(app) === id).length
    + found.filter((item) => categoryOf(item) === id).length;
  // No numbers, and nothing that reads as "none", until the directory is here: a small number first would jump.
  const counted = shelf.state !== 'unknown';
  const choices = [
    { value: 'all' as const, label: translate('apps.marketCategoryAll'), count: counted ? builtin.results.length + found.length : undefined },
    ...ids.map((id) => ({ value: id, label: categoryLabel(id, locale), count: counted ? count(id) : undefined })),
  ];
  const active = choices.some(({ value }) => value === category) ? category : 'all';
  const visible = builtin.results
    .filter((app) => active === 'all' || appCategory(app) === active)
    .sort((a, b) => Number(b.state === 'connected') - Number(a.state === 'connected'));
  const listed = found.filter((item) => active === 'all' || categoryOf(item) === active);
  const scope = `${active}\n${query}`;
  const [page, setPage] = useState({ scope, size: PAGE });
  const size = page.scope === scope ? page.size : PAGE;
  const more = listed.length > size;
  const rows = visible.length + listed.length;
  const sentinel = useMoreOnScroll(() => setPage({ scope, size: size + PAGE }), more);
  const needs = (item: DirectoryEntry) => {
    const need = directoryNeeds(item);
    return need && translate(need === 'key' ? 'apps.directory.needsKey' : 'apps.directory.needsConfig');
  };
  const status = (item: DirectoryEntry) => {
    const server = shelf.added.get(item.server);
    const install = connectorInstall(host.key, item.server);
    if (install) return translate(install.running ? 'apps.directory.connecting' : 'apps.directory.connectFailed');
    if (!server) return needs(item);
    if (!server.auth) return translate('apps.directory.added');
    return translate(server.check?.status === 'needs-login' ? 'apps.directory.signInExpired' : 'integrations.deviceConnected');
  };
  const card = (app: T) => (
    <MarketRow
      key={app.id}
      testId={`connector-market-card-${app.id}`}
      name={app.name}
      description={app.description}
      detail={categoryLabel(appCategory(app), locale)}
      icon={icon(app, 36)}
      status={app.state === 'connected' ? translate('integrations.deviceConnected') : undefined}
      onOpen={() => open(app.id)}
    />
  );
  return (
    <>
      <MarketCategoryBar choices={choices} selected={active} onChange={setCategory} testIdPrefix="connector-market-chip" />
      {rows > 0 ? (
        <MarketList title={translate(builtin.searching ? 'apps.searchResults' : 'apps.tabConnectors')} heading={builtin.searching} testId="connector-market-grid">
          {visible.map((app) => card(app))}
          {listed.slice(0, size).map((item) => (
            <MarketRow
              key={item.id}
              testId={`connector-directory-card-${item.server}`}
              name={item.name}
              description={locale.startsWith('zh') ? item.zh : item.en}
              detail={categoryLabel(categoryOf(item), locale)}
              icon={<DirectoryIcon entry={item} />}
              status={status(item)}
              statusFailed={connectorInstall(host.key, item.server)?.running === false}
              onOpen={() => setEntry(item)}
            />
          ))}
        </MarketList>
      ) : counted ? (
        <div className="mk-empty" role="status">{translate('apps.noConnectors')}</div>
      ) : null}
      {(!counted || more) && (
        <div ref={sentinel} data-testid="connector-market-more">
          <ShelfSkeleton more={rows > 0} label={translate('apps.directory.loading')} />
        </div>
      )}
      {shelf.state === 'error' && <div className="mk-status" role="alert">{translate('apps.connectorDirectoryUnavailable')}</div>}
      {entry && <DirectoryDetail entry={entry} onClose={() => setEntry(null)} />}
    </>
  );
}

// The rows read installs under way.
const Catalog = observer(CatalogView) as typeof CatalogView;

function WithDirectory<T extends CatalogApp>(props: ConnectorMarketProps<T>) {
  const directory = useReplica(connectorDirectory, []);
  const library = useMcpLibrary();
  return <Catalog {...props} shelf={{
    // Empty while unread; `state` says so.
    entries: directory.state === 'value' ? directory.value : [],
    state: directory.state,
    added: new Map(library.servers?.map((server) => [server.name, server])),
  }} />;
}

/** A directory entry runs from the computer's own connector list, so a browser is offered the built-ins only. */
function Market<T extends CatalogApp>(props: ConnectorMarketProps<T>) {
  return platform.capabilities.agentRuntime ? <WithDirectory {...props} /> : <Catalog {...props} shelf={NO_DIRECTORY} />;
}

export const ConnectorMarketCatalog = observer(Market) as typeof Market;
