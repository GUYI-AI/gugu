import { useState, type ReactNode } from 'react';
import {
  appCategory, connectedAppsCatalog, type AppCategoryId, type CatalogApp,
} from '@/components/connections/connected-app-catalog';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { MarketRow, MarketCategoryBar, MarketList } from './desktop-market-list';

type ConnectorMarketProps<T extends CatalogApp> = {
  apps: readonly T[];
  query: string;
  isConnectionKnown: (app: T) => boolean;
  open: (id: string) => void;
  icon: (app: T, size: number) => ReactNode;
};

export function ConnectorMarketCatalog<T extends CatalogApp>({
  apps, query, open, icon,
}: ConnectorMarketProps<T>) {
  const { translate, locale } = useSessionMessages();
  const [category, setCategory] = useState<AppCategoryId | 'all'>('all');
  const directory = connectedAppsCatalog(apps, { tab: 'all', query, category: null }, locale);
  const choices = [
    { value: 'all' as const, label: translate('apps.marketCategoryAll'), count: directory.results.length },
    ...directory.categories.map(({ id, title }) => ({
      value: id, label: title, count: directory.results.filter((app) => appCategory(app) === id).length,
    })),
  ];
  const active = choices.some(({ value }) => value === category) ? category : 'all';
  const visible = directory.results
    .filter((app) => active === 'all' || appCategory(app) === active)
    .sort((a, b) => Number(b.state === 'connected') - Number(a.state === 'connected'));
  const card = (app: T) => (
    <MarketRow
      key={app.id}
      testId={`connector-market-card-${app.id}`}
      name={app.name}
      description={app.description}
      detail={directory.categories.find(({ id }) => id === appCategory(app))?.title}
      icon={icon(app, 36)}
      status={app.state === 'connected' ? translate('integrations.deviceConnected') : undefined}
      onOpen={() => open(app.id)}
    />
  );
  return (
    <>
      <MarketCategoryBar choices={choices} selected={active} onChange={setCategory} testIdPrefix="connector-market-chip" />
      {visible.length > 0 ? (
        <MarketList title={translate(directory.searching ? 'apps.searchResults' : 'apps.tabConnectors')} heading={directory.searching} testId="connector-market-grid">
          {visible.map((app) => card(app))}
        </MarketList>
      ) : (
        <div className="mk-empty" role="status">{translate('apps.noConnectors')}</div>
      )}
    </>
  );
}
