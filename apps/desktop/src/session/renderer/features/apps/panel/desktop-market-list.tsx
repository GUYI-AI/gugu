import type { ReactNode } from 'react';
import { type IconComponent } from '@/lib/icons';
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
      <MarketRailList label={translate('apps.categories')} title={translate('apps.categories')} testId={`${testIdPrefix}s`}>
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

export function MarketList({ title, heading, stale, testId, children }: {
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
      <ul className="mk-market-list" aria-label={title}>{children}</ul>
    </section>
  );
}

export function MarketRow({ testId, name, icon, description, status, statusFailed, selected, deprecated, onOpen, resource, detail, trailing }: {
  /** What follows the second line: how many times it was installed. */
  trailing?: ReactNode;
  testId: string;
  name: string;
  icon: ReactNode;
  description: string;
  status?: string;
  /** `status` says something went wrong. */
  statusFailed?: boolean;
  selected?: boolean;
  deprecated?: boolean;
  onOpen: () => void;
  resource?: ResourceContext;
  /** The hover title when the row's name alone does not say enough. */
  detail?: string;
}) {
  const open = (
    <button type="button" className="mk-market-open" data-testid={testId} aria-current={selected || undefined} onClick={onOpen}>
      {icon}
      <span className="mk-market-copy">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-semibold" data-deprecated={deprecated || undefined} title={detail || name}>{name}</span>
          {status && <span className={`mk-market-sub truncate${statusFailed ? ' !text-destructive' : ''}`} title={status}>{status}</span>}
        </span>
        {trailing
          ? <span className="mk-market-sub flex min-w-0 items-center gap-2"><span className="truncate" title={description}>{description}</span>{trailing}</span>
          : <span className="mk-market-sub truncate" title={description}>{description}</span>}
      </span>
    </button>
  );
  return (
    <li className="gg-row mk-market-row" data-selected={selected || undefined}>
      {resource ? <ResourceMenu resource={resource} allowOnTrigger>{open}</ResourceMenu> : open}
    </li>
  );
}
