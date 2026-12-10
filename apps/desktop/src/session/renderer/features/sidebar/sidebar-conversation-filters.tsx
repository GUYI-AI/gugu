import { Fragment } from 'react';
import { ListTree, X } from '@/lib/icons';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuGroup, DropdownMenuSeparator } from '@/components/ui/Menu';
import { Button } from '@/components/ui/Button';
import { SIDEBAR_CONVERSATION_TYPES, SIDEBAR_MESSAGE_FILTERS, toggleSidebarFilter, useSidebarFilters, type SidebarFilter } from '@/lib/sidebarChatsBridge';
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

function FilterControls() {
  const { translate } = useSessionMessages();
  const filters = useSidebarFilters();
  const label = translate('sidebar.filterTypes');
  const groups: { label: string; options: { key: SidebarFilter; label: string }[] }[] = [
    {
      label: translate('sidebar.filterGroup.status'),
      options: SIDEBAR_MESSAGE_FILTERS.map(key => ({ key, label: translate(`sidebar.filterMessage.${key}`) })),
    },
    {
      label: translate('sidebar.filterGroup.type'),
      options: SIDEBAR_CONVERSATION_TYPES.map(key => ({ key, label: translate(`sidebar.filterType.${key}`) })),
    },
  ];
  const activeOptions = groups.flatMap(group => group.options).filter(option => filters.includes(option.key));
  const showMessages = activeOptions.length === 0;
  return (
    <div className="flex flex-wrap items-center justify-start gap-1 pl-3 pr-2 pb-1.5">
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger
          openOnHover
          delay={100}
          closeDelay={180}
          aria-label={showMessages ? undefined : label}
          render={
            <Button variant="ghost" size="sm"
              className={`${filterButtonClass} bg-[var(--muted)] aria-expanded:bg-[var(--card)] ${showMessages ? 'min-w-0 max-w-full !gap-1 !px-2 text-xs' : 'w-6 !px-0'}`}>
              <ListTree className="size-3.5 shrink-0" />
              {showMessages && <span className="truncate">{translate('sidebar.filterMessage.all')}</span>}
            </Button>
          }
        />
        <DropdownMenu.Content align="start" sideOffset={3} aria-label={label} className="min-w-40">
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
      {activeOptions.map(option => (
        <Button key={option.key} variant="secondary" size="sm"
          className={`${filterButtonClass} gap-1 whitespace-nowrap bg-[var(--card)] !px-2 text-xs`}
          aria-label={translate('sidebar.removeFilter', { name: option.label })} onClick={() => toggleSidebarFilter(option.key)}>
          {option.label}
          <X className="size-3 opacity-60" aria-hidden="true" />
        </Button>
      ))}
    </div>
  );
}
