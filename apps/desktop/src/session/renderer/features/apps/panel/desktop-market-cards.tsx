import type { ReactNode } from 'react';
import { Check, Plus, type IconComponent } from '@/lib/icons';
import { ResourceMenu } from '@/components/ResourceMenu';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { MarketRailList, MarketRailRow, MarketShellSlot } from './market-rail';
import type { ResourceContext } from '@shared/resource-actions';

export type MarketCategoryChoice<T extends string> = {
  value: T;
  label: string;
  icon?: IconComponent;
  /** How many the category holds, where the section counts a whole list (Apps pages its market, so it has none). */
  count?: number;
};

/** What narrows a market: its categories, as the rail's rows (market-rail.tsx), with how many each holds. */
export function MarketCategoryBar<T extends string>({
  choices, selected, onChange, testIdPrefix,
}: {
  choices: readonly MarketCategoryChoice<T>[];
  selected: T;
  onChange: (value: T) => void;
  testIdPrefix: string;
}) {
  const { translate } = useSessionMessages();
  return (
    <MarketShellSlot slot="rail">
      <MarketRailList label={translate('apps.infoCategory')} title={translate('apps.infoCategory')} testId={`${testIdPrefix}s`}>
        {choices.map(({ value, label, icon: Icon, count }) => (
          <MarketRailRow key={value} selected={value === selected} onSelect={() => onChange(value)} icon={Icon} title={label} label={label}
            testId={`${testIdPrefix}-${value}`} trailing={count === undefined ? undefined : <span className="mk-rail-count">{count}</span>}>
            {label}
          </MarketRailRow>
        ))}
      </MarketRailList>
    </MarketShellSlot>
  );
}

export function MarketGrid({ title, heading, stale, testId, children }: {
  title: string;
  heading?: boolean;
  stale?: string | null;
  testId: string;
  children: ReactNode;
}) {
  return (
    <section className="mk-market-section" data-testid={testId}>
      {heading && <h3>{title}</h3>}
      {stale && <p className="mk-stale" data-testid="app-market-stale">{stale}</p>}
      <ul className="mk-market-grid" aria-label={title}>{children}</ul>
    </section>
  );
}

export function MarketCard({ testId, name, icon, publisher, category, description, installed, statusLabel, deprecated, selected, onOpen, resource }: {
  testId: string;
  name: string;
  icon: ReactNode;
  publisher?: string;
  category?: string;
  description: string;
  installed?: boolean;
  statusLabel?: string;
  deprecated?: boolean;
  /** The one whose page is open beside the list. */
  selected?: boolean;
  onOpen: () => void;
  resource?: ResourceContext;
}) {
  const { translate } = useSessionMessages();
  const card = (
    <button type="button" className="mk-market-card" data-testid={testId} aria-current={selected || undefined} onClick={onOpen}>
      <span className="mk-market-card-header">
        {icon}
        <span className="mk-market-card-identity">
          <span className="mk-market-card-name" data-deprecated={deprecated || undefined} title={name}>{name}</span>
          <span className="mk-market-card-description" title={description}>{description}</span>
        </span>
        {installed !== undefined && (
          <span className="mk-market-card-mark" data-installed={installed} aria-hidden>
            {installed ? <Check className="size-4" /> : <Plus className="size-4" />}
          </span>
        )}
      </span>
      {(publisher || category || installed) && (
        <span className="mk-market-card-meta">
          {publisher && <span className="truncate" title={publisher}>{publisher}</span>}
          {category && <span>{category}</span>}
          {installed && (
            <span className="mk-market-card-installed">
              <Check className="size-3" aria-hidden />
              {statusLabel ?? translate('apps.installedMark')}
            </span>
          )}
        </span>
      )}
    </button>
  );
  return <li>{resource ? <ResourceMenu resource={resource} allowOnTrigger>{card}</ResourceMenu> : card}</li>;
}
