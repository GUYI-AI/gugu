import { Fragment, useEffect, type ReactNode } from 'react';
import { ChevronDown, ListTree, X } from '@/lib/icons';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuGroup, DropdownMenuSeparator } from '@/components/ui/Menu';
import { Button } from '@/components/ui/Button';
import { SIDEBAR_CONVERSATION_TYPES, SIDEBAR_MESSAGE_FILTERS, toggleSidebarFilter, useSidebarFilters, useSidebarGroupAgents, useSidebarBirthGroup, setSidebarBirthGroup, type SidebarFilter } from '@/lib/sidebarChatsBridge';
import { sidebarRailTextOpacity, useSidebarProgressFollow } from '@renderer/lib/layout/layout-provider';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

const filterButtonClass = 'window-no-drag-region cursor-pointer !min-h-6 rounded-(--radius-capsule)';

// Track the full height, including wrapped chips, without measuring it on every drag frame.
function followFilterRow(row: HTMLDivElement, progress: number, railLayout: boolean) {
  const height = railLayout ? 0 : Math.min(1, progress * 2);
  const folded = railLayout || progress < 1;
  row.style.gridTemplateRows = `${height}fr`;
  row.style.opacity = String(railLayout ? 0 : sidebarRailTextOpacity(progress));
  row.style.overflow = folded ? 'clip' : '';
  row.toggleAttribute('inert', folded);
}

export function SidebarConversationFilters() {
  const rowRef = useSidebarProgressFollow<HTMLDivElement>(followFilterRow);
  return (
    <div ref={rowRef} className="grid shrink-0" data-sidebar-filters="">
      <div className="min-h-0">
        <FilterControls />
      </div>
    </div>
  );
}

export function FilterControls({ phone = false, extra }: { phone?: boolean; extra?: ReactNode }) {
  const { translate } = useSessionMessages();
  const selected = useSidebarFilters();
  const filters = phone ? selected.filter(key => key !== 'groupAgent') : selected;
  const label = translate('sidebar.filterTypes');
  const groups: { label: string; options: { key: SidebarFilter; label: string }[] }[] = [
    {
      label: translate('sidebar.filterGroup.status'),
      options: SIDEBAR_MESSAGE_FILTERS.map(key => ({ key, label: translate(`sidebar.filterMessage.${key}`) })),
    },
    {
      label: translate('sidebar.filterGroup.type'),
      options: SIDEBAR_CONVERSATION_TYPES.filter(key => !phone || key !== 'groupAgent').map(key => ({ key, label: translate(`sidebar.filterType.${key}`) })),
    },
  ];
  const activeOptions = groups.flatMap(group => group.options).filter(option => filters.includes(option.key));
  const showMessages = activeOptions.length === 0;
  return (
    <div className={phone ? "gg-phone-filters" : "flex flex-wrap items-center justify-start gap-1 pl-(--sidebar-line) pr-2 pb-1.5"} data-testid={phone ? "phone-inbox-filters" : undefined}>
      <DropdownMenu.Root modal={false}>
        <FilterTrigger phone={phone} label={label} allLabel={translate('sidebar.filterMessage.all')} showMessages={showMessages} />
        <DropdownMenu.Content align="start" sideOffset={phone ? 0 : 3} aria-label={label}
          className={phone ? "gg-phone-filter-menu" : undefined} data-testid={phone ? "phone-filter-menu" : undefined}>
          {groups.map((group, index) => (
            <Fragment key={group.label}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuGroup label={group.label}>
                {group.options.map(option => (
                  <DropdownMenuCheckboxItem key={option.key} checked={filters.includes(option.key)} closeOnClick={false}
                    onCheckedChange={() => toggleSidebarFilter(option.key)}>
                    {option.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuGroup>
            </Fragment>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      {extra}
      {activeOptions.map(option => <FilterChip key={option.key} option={option} phone={phone}
        label={translate('sidebar.removeFilter', { name: option.label })} />)}
      {filters.includes('groupAgent') && <BirthGroupPicker />}
    </div>
  );
}

function BirthGroupPicker() {
  const { translate } = useSessionMessages();
  const agents = useSidebarGroupAgents();
  const groups = new Map(agents.map(({ home }) => [home.chatId, home.name]));
  const selected = useSidebarBirthGroup();
  const all = translate('sidebar.allBirthGroups');
  const label = translate('sidebar.birthGroup');
  const name = selected && groups.get(selected);
  useEffect(() => {
    if (selected && agents.length && !name) setSidebarBirthGroup(null);
  }, [selected, agents.length, name]);
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger aria-label={label} render={
        <Button variant="ghost" size="sm" className={`${filterButtonClass} ml-auto max-w-32 min-w-0 !gap-1 !px-2 text-xs`}>
          <span className="truncate">{name || all}</span><ChevronDown size={12} />
        </Button>
      } />
      <DropdownMenu.Content align="end" sideOffset={3}>
        <DropdownMenuGroup label={label}>
          <DropdownMenuCheckboxItem checked={!selected} onCheckedChange={() => setSidebarBirthGroup(null)}>{all}</DropdownMenuCheckboxItem>
          {[...groups].map(([id, title]) => (
            <DropdownMenuCheckboxItem key={id} checked={selected === id} onCheckedChange={() => setSidebarBirthGroup(id)}>{title}</DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

function FilterTrigger({ phone, label, allLabel, showMessages }: { phone: boolean; label: string; allLabel: string; showMessages: boolean }) {
  if (phone) return <DropdownMenu.Trigger data-phone-filter-trigger="" aria-label={label}><ListTree />{showMessages && <span>{allLabel}</span>}</DropdownMenu.Trigger>;
  return <DropdownMenu.Trigger
    openOnHover
    delay={100}
    closeDelay={180}
    aria-label={showMessages ? undefined : label}
    render={
      <Button variant="ghost" size="sm"
        className={`${filterButtonClass} aria-expanded:bg-[var(--tray-bg)] ${showMessages ? '-ml-2 min-w-0 max-w-full !gap-1 !px-2 text-xs' : 'w-6 !px-0'}`}>
        <ListTree className="size-3.5 shrink-0" />
        {showMessages && <span className="truncate">{allLabel}</span>}
      </Button>
    }
  />;
}

function FilterChip({ phone, label, option }: { phone: boolean; label: string; option: { key: SidebarFilter; label: string } }) {
  const toggle = () => toggleSidebarFilter(option.key);
  if (phone) return <Button variant="ghost" data-filter={option.key} onClick={toggle} aria-label={label}>{option.label}<X /></Button>;
  return <Button variant="secondary" size="sm"
    className={`${filterButtonClass} gap-1 whitespace-nowrap bg-[var(--card)] !px-2 text-xs`}
    aria-label={label} onClick={toggle}>
    {option.label}
    <X className="size-3 opacity-60" aria-hidden="true" />
  </Button>;
}
