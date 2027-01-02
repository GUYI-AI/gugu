import { NotificationSlot } from '@/components/needsYou/NotificationSlot';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, ListTree, X } from '@/lib/icons';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuGroup, DropdownMenuSeparator, MenuSearch, useMenuSearch, searchableMenuClassName } from '@/components/ui/Menu';
import { Button } from '@/components/ui/Button';
import { SIDEBAR_CONVERSATION_TYPES, SIDEBAR_MESSAGE_FILTERS, toggleSidebarFilter, categoryFilterKey, useSidebarGroupAgents, useSidebarBirthGroup, setSidebarBirthGroup, type SidebarFilterKey } from '@/lib/sidebarChatsBridge';
import { useSidebarFilters } from '@/lib/messages/useSidebarFilters';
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
      <div className="min-h-0 min-w-0">
        <FilterControls extra={<NotificationSlot part="toggle" location="filters" tone="strong" />} />
      </div>
    </div>
  );
}

export function FilterControls({ phone = false, chipsOnly = false, extra }: { phone?: boolean; chipsOnly?: boolean; extra?: ReactNode }) {
  const { translate } = useSessionMessages();
  const [open, setOpen] = useState(false);
  const { keys, categories } = useSidebarFilters(open);
  const label = translate('sidebar.filterTypes');
  const groups: { label: string; options: { key: SidebarFilterKey; label: string }[] }[] = [
    {
      label: translate('sidebar.filterGroup.status'),
      options: SIDEBAR_MESSAGE_FILTERS.map(key => ({ key, label: translate(`sidebar.filterMessage.${key}`) })),
    },
    {
      label: translate('sidebar.filterGroup.type'),
      options: SIDEBAR_CONVERSATION_TYPES.map(key => ({ key, label: translate(`sidebar.filterType.${key}`) })),
    },
  ];
  if (categories?.length) groups.push({
    label: translate('sidebar.myCategories'),
    options: categories.map(({ id, name }) => ({ key: categoryFilterKey(id), label: name })),
  });
  const activeOptions = groups.flatMap(group => group.options).filter(option => keys.includes(option.key));
  const Container = phone ? 'span' : 'div';
  const showMessages = phone || activeOptions.length === 0;
  return (
    <Container className={phone ? "gg-phone-filters" : "flex flex-wrap items-center justify-start gap-1 pl-(--sidebar-line) pr-2 pb-1.5"} data-testid={phone ? chipsOnly ? "phone-filter-chips" : "phone-inbox-filters" : undefined}>
      {!chipsOnly && <DropdownMenu.Root modal={false} onOpenChange={setOpen}>
        <FilterTrigger phone={phone} label={label} allLabel={translate('sidebar.filterMessage.all')} showMessages={showMessages} />
        <DropdownMenu.Content align="start" sideOffset={phone ? 0 : 3} aria-label={label}
          className={phone ? "gg-phone-filter-menu" : undefined} data-testid={phone ? "phone-filter-menu" : undefined}>
          {groups.map((group, index) => (
            <Fragment key={group.label}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuGroup label={group.label}>
                {group.options.map(option => (
                  <DropdownMenuCheckboxItem key={option.key} checked={keys.includes(option.key)} closeOnClick={false}
                    onCheckedChange={() => toggleSidebarFilter(option.key)}>
                    <span className="max-w-56 truncate" title={option.label}>{option.label}</span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuGroup>
            </Fragment>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Root>}
      {extra}
      {(!phone || chipsOnly) && activeOptions.map(option => <FilterChip key={option.key} option={option} phone={phone}
        label={translate('sidebar.removeFilter', { name: option.label })} />)}
      {!phone && keys.includes('agent') && <BirthGroupPicker />}
    </Container>
  );
}

function BirthGroupPicker() {
  const { translate } = useSessionMessages();
  const agents = useSidebarGroupAgents();
  const groups = new Map(agents.map(({ home }) => [home.chatId, home.name]));
  const selected = useSidebarBirthGroup();
  const all = translate('sidebar.allBirthGroups');
  const label = translate('sidebar.birthGroup');
  const name = selected ? groups.get(selected) : undefined;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (selected && name === undefined) setSidebarBirthGroup(null);
  }, [selected, name]);
  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger aria-label={label} render={
        <Button variant="ghost" size="sm" title={name || all} className={`${filterButtonClass} ml-auto min-w-0 max-w-full !gap-1 !px-2 text-xs`}>
          <span className="shrink-0 text-[var(--muted-fg)]">{label}</span>
          <span className="truncate">{name || all}</span>
          <ChevronDown className="shrink-0 opacity-60" size={12} />
        </Button>
      } />
      <DropdownMenu.Content align="end" sideOffset={4} className={searchableMenuClassName}>
        {open && <GroupChoices groups={groups} selected={selected} label={label} all={all} />}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

function GroupChoices({ groups, selected, label, all }: {
  groups: ReadonlyMap<string, string>; selected: string | null; label: string; all: string;
}) {
  const { search, shown } = useMenuSearch([...groups], ([, name]) => name);
  return <>
    {search && <MenuSearch {...search} />}
    <DropdownMenuGroup label={label}>
      <DropdownMenuCheckboxItem closeOnClick checked={!selected} onCheckedChange={() => setSidebarBirthGroup(null)}>{all}</DropdownMenuCheckboxItem>
      {shown.map(([id, title]) => (
        <DropdownMenuCheckboxItem key={id} closeOnClick checked={selected === id} onCheckedChange={() => setSidebarBirthGroup(id)}>
          <span className="max-w-56 truncate">{title}</span>
        </DropdownMenuCheckboxItem>
      ))}
    </DropdownMenuGroup>
  </>;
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

function FilterChip({ phone, label, option }: { phone: boolean; label: string; option: { key: SidebarFilterKey; label: string } }) {
  const toggle = () => toggleSidebarFilter(option.key);
  if (phone) return <Button variant="ghost" className="min-w-0 max-w-full" data-filter={option.key} onClick={toggle} aria-label={label}><span className="truncate">{option.label}</span><X className="shrink-0" /></Button>;
  return <Button variant="secondary" size="sm"
    className={`${filterButtonClass} min-w-0 max-w-full gap-1 whitespace-nowrap bg-[var(--card)] !px-2 text-xs`}
    aria-label={label} onClick={toggle}>
    <span className="truncate">{option.label}</span>
    <X className="size-3 shrink-0 opacity-60" aria-hidden="true" />
  </Button>;
}
