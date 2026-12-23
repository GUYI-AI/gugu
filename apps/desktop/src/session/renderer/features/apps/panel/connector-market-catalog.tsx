import { useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import {
  appCategory, APP_CATEGORIES, categoryLabel, connectedAppsCatalog, type AppCategoryId, type CatalogApp,
} from '@/components/connections/connected-app-catalog';
import { connectorDirectory, directoryNeeds, searchDirectory, type DirectoryEntry } from '@/components/connections/connector-directory';
import { useReplica } from '@/lib/replica';
import { useMcpLibrary } from '@renderer/features/mcp/components/use-mcp-library';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useMoreOnScroll } from '../skill-market/skill-market';
import { ShelfSkeleton } from './app-skeletons';
import { DirectoryDetail, DirectoryIcon } from './connector-directory';
import { MarketRow, MarketCategoryBar, MarketList } from './desktop-market-list';

/** Directory rows drawn at a time: there are far more than a screen holds. */
const PAGE = 48;

type ConnectorMarketProps<T extends CatalogApp> = {
  apps: readonly T[];
  query: string;
  open: (id: string) => void;
  icon: (app: T, size: number) => ReactNode;
};

function Catalog<T extends CatalogApp>({
  apps, query, open, icon,
}: ConnectorMarketProps<T>) {
  const { translate, locale } = useSessionMessages();
  const [category, setCategory] = useState<AppCategoryId | 'all'>('all');
  const builtin = connectedAppsCatalog(apps, { tab: 'all', query, category: null }, locale);
  const directory = useReplica(connectorDirectory, []);
  const library = useMcpLibrary();
  const [entry, setEntry] = useState<DirectoryEntry | null>(null);
  // null until the directory is read (or could not be): the built-ins are drawn without it.
  const found = directory.state === 'value' ? searchDirectory(directory.value, query, apps) : null;
  const categoryOf = (item: DirectoryEntry) => Object.hasOwn(APP_CATEGORIES, item.category) ? item.category : 'other';
  // The built-ins' categories in their order, then what only the directory has; "Other" stays last.
  const ids = [...new Set([...builtin.categories.map(({ id }) => id), ...(found?.map(categoryOf) ?? [])])]
    .sort((a, b) => Number(a === 'other') - Number(b === 'other'));
  const count = (id: AppCategoryId) => builtin.results.filter((app) => appCategory(app) === id).length
    + (found?.filter((item) => categoryOf(item) === id).length ?? 0);
  // No numbers until the directory is here: a small one first would jump.
  const counted = directory.state !== 'unknown';
  const choices = [
    { value: 'all' as const, label: translate('apps.marketCategoryAll'), count: counted ? builtin.results.length + (found?.length ?? 0) : undefined },
    ...ids.map((id) => ({ value: id, label: categoryLabel(id, locale), count: counted ? count(id) : undefined })),
  ];
  const active = choices.some(({ value }) => value === category) ? category : 'all';
  const visible = builtin.results
    .filter((app) => active === 'all' || appCategory(app) === active)
    .sort((a, b) => Number(b.state === 'connected') - Number(a.state === 'connected'));
  const listed = found?.filter((item) => active === 'all' || categoryOf(item) === active);
  const scope = `${active}\n${query}`;
  const [page, setPage] = useState({ scope, size: PAGE });
  const size = page.scope === scope ? page.size : PAGE;
  const shown = listed?.slice(0, size);
  const more = !!listed && listed.length > size;
  const rows = visible.length + (shown?.length ?? 0);
  const sentinel = useMoreOnScroll(() => setPage({ scope, size: size + PAGE }), more);
  const added = new Set(library.servers?.map((server) => server.name));
  const needs = (item: DirectoryEntry) => {
    const need = directoryNeeds(item);
    return need && translate(need === 'key' ? 'apps.directory.needsKey' : 'apps.directory.needsConfig');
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
          {shown?.map((item) => (
            <MarketRow
              key={item.id}
              testId={`connector-directory-card-${item.server}`}
              name={item.name}
              description={locale.startsWith('zh') ? item.zh : item.en}
              detail={categoryLabel(categoryOf(item), locale)}
              icon={<DirectoryIcon entry={item} />}
              status={added.has(item.server) ? translate('apps.directory.added') : needs(item)}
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
      {directory.state === 'error' && <div className="mk-status" role="alert">{translate('apps.connectorDirectoryUnavailable')}</div>}
      {entry && <DirectoryDetail entry={entry} onClose={() => setEntry(null)} />}
    </>
  );
}

export const ConnectorMarketCatalog = observer(Catalog) as typeof Catalog;
