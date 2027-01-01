import { Combobox } from '@gugu/session-ui/react/primitives';
import { useContext, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, LayoutGrid, UserRound, ArrowUp, ArrowDown, Search } from '@/lib/icons';
import { cn } from '@/lib/cn';
import { DropdownMenu, MenuItem } from '@/components/ui/Menu';
import { RowHoverCard } from '@/components/ui/RowHoverCard';
import { RowHoverCardController, useRowHoverCardOpen, useRowHoverCardTrigger } from '@/components/ui/rowHoverCardController';
import { ExpertAvatar } from '@/components/ExpertAvatar';
import type { Expert } from '@/lib/experts';
import { useExpertPickerList } from '@renderer/features/apps/market-experts';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { sessionComposerTrayTriggerClassName } from './session-composer-styles';

// Only the row under the pointer or the keys is lit (the menu's own highlight); the chosen one has its check.
// `group`: the lit row shows its ↵.
const row = 'group';

/** A row's card beside it: the product's row hover card (its wait, its swap, its turn to the other side where there is no room). */
const expertPreviewCard = new RowHoverCardController('composer-expert');

/**
 * 「不用专家 ⌄」 beside the folder picker on a new-agent composer (owner 05:21 design): which expert the agent is created
 * carrying. The menu lists every expert (used ones first), a search over name, profession, category, description and tags,
 * and 「不用专家」 first, the default. Hovering a row, or reaching it by key, shows its card beside it: the expert's three
 * quick prompts.
 */
export function ComposerExpertPicker({ choice, onPick, onOpenMarket, disabled }: {
  choice: Expert | null;
  onPick: (choice: Expert | null) => void;
  /** 「去市场找更多」: the market's expert tab. */
  onOpenMarket: () => void;
  disabled?: boolean;
}) {
  const { translate } = useSessionMessages();
  const layout = useContext(Combobox.Layout);
  const [query, setQuery] = useState('');
  const { catalog, rows } = useExpertPickerList(query);
  // The choice as the catalog has it now, in the UI language of this moment.
  const chosen = choice && (catalog?.byId[choice.id] ?? choice);

  return (
    <DropdownMenu.Root onOpenChange={(open) => { if (!open) setQuery(''); }}>
      <DropdownMenu.Trigger className={cn(sessionComposerTrayTriggerClassName, 'max-w-[45%] shrink-0', chosen && 'text-(--em-foreground)')} data-testid="composer-expert-trigger" aria-label={translate('expert.choose')} disabled={disabled}>
        {chosen ? <ExpertAvatar expert={chosen} size={14} /> : <UserRound className="size-3 shrink-0" aria-hidden />}
        <span className="truncate">{chosen ? chosen.name : translate('expert.none')}</span>
        <ChevronDown className="size-3 shrink-0" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side={layout?.side ?? 'top'} align={layout?.align ?? 'start'} sideOffset={layout?.sideOffset}
        className={cn('flex w-[400px] min-w-0 max-w-[min(400px,calc(100vw-2rem))] flex-col !p-0', layout?.className)}
        style={layout ? undefined : { maxHeight: 'min(var(--available-height), 560px)' }} data-testid="composer-expert-menu">
        <label className="mx-1 flex items-center gap-2 border-b border-[var(--border)] px-3 py-2">
          <Search size={14} aria-hidden className="shrink-0 text-[var(--menu-icon)]" />
          <input value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (!['Escape', 'Tab', 'ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) event.stopPropagation(); }}
            placeholder={translate('expert.searchExperts')}
            aria-label={translate('expert.searchExperts')}
            className="min-w-0 flex-1 bg-transparent text-[length:var(--font-body)] text-inherit outline-none placeholder:text-[var(--menu-icon)]"
            data-testid="composer-expert-search" />
        </label>
        {/* Not a Tab stop: Chromium makes a scroller whose rows take no Tab focus a stop of its own, ringing the whole
            list. The keys move along the rows (↑ ↓). */}
        <div className="min-h-0 flex-1 overflow-y-auto p-1" tabIndex={-1}
          onScroll={() => { if (expertPreviewCard.activeKey) expertPreviewCard.close(expertPreviewCard.activeKey); }}>
          {!query.trim() ? (
            <MenuItem className={row} checked={chosen === null} onClick={() => onPick(null)} data-testid="composer-expert-none">
              <span className="flex items-center gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-full border border-[var(--border)] text-(--em-foreground-muted)"><UserRound size={14} aria-hidden /></span>
                <TwoLines title={translate('expert.none')} detail={translate('expert.noneHint')} />
              </span>
            </MenuItem>
          ) : null}
          {catalog ? rows.map((expert) => (
            <ExpertRow key={expert.id} expert={expert} checked={chosen?.id === expert.id} onPick={() => onPick(expert)} />
          )) : null}
          {catalog && query.trim() && !rows.length ? (
            <div className="px-3 py-6 text-center text-[length:var(--font-body)] text-(--em-foreground-muted)">
              <div className="font-medium text-(--em-foreground)">{translate('expert.noResults', { query: query.trim() })}</div>
              <div>{translate('expert.tryOther')}</div>
            </div>
          ) : null}
        </div>
        <div className="flex items-center gap-2 border-t border-[var(--border)] py-1 ps-1 pe-3 text-[length:var(--font-caption)] text-(--em-foreground-muted)">
          <MenuItem className="w-auto" icon={<LayoutGrid size={12} aria-hidden />} onClick={onOpenMarket} data-testid="composer-expert-market">
            {translate('expert.toMarket')}
          </MenuItem>
          <span className="ms-auto flex shrink-0 items-center gap-1 whitespace-nowrap"><Key><ArrowUp size={10} /></Key><Key><ArrowDown size={10} /></Key>{translate('expert.keysSelect')}</span>
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap"><Key>↵</Key>{translate('expert.keysConfirm')}</span>
        </div>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

/** One expert in the menu, with its card beside it while pointed at (or reached by key). */
function ExpertRow({ expert, checked, onPick }: { expert: Expert; checked: boolean; onPick: () => void }) {
  const anchor = useRef<HTMLDivElement>(null);
  const { onPointerEnter, onPointerLeave, onPointerDown } = useRowHoverCardTrigger(expertPreviewCard, expert.id);
  const open = useRowHoverCardOpen(expertPreviewCard, expert.id);
  return (
    <>
      {/* The menu moves focus onto the row it lights, under the pointer too: only a key's focus opens at once. */}
      <div ref={anchor} data-row-hover-trigger={expertPreviewCard.list} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}
        onPointerDown={onPointerDown} onFocusCapture={(event) => { if ((event.target as Element).matches(':focus-visible')) expertPreviewCard.open(expert.id); }}>
        <MenuItem className={row} checked={checked} onClick={onPick} data-testid="composer-expert-row">
          <span className="flex w-full min-w-0 items-center gap-3">
            <ExpertAvatar expert={expert} size={32} />
            <TwoLines title={expert.name} aside={expert.profession} detail={expert.description} />
            <Key className="ms-auto hidden size-6 rounded-md bg-[var(--menu-bg)] group-data-[highlighted]:inline-grid">↵</Key>
          </span>
        </MenuItem>
      </div>
      {open ? (
        <RowHoverCard card={expertPreviewCard} rowKey={expert.id} anchor={() => anchor.current} label={expert.name} className="w-[300px] p-4">
          <ExpertPreviewCard expert={expert} />
        </RowHoverCard>
      ) : null}
    </>
  );
}

function Key({ children, className = 'inline-grid' }: { children: ReactNode; className?: string }) {
  return <span className={cn('size-4 shrink-0 place-items-center rounded border border-[var(--border)]', className)} aria-hidden>{children}</span>;
}

function TwoLines({ title, aside, detail }: { title: string; aside?: string; detail: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="truncate font-medium text-(--em-foreground)">{title}</span>
        {aside ? <span className="shrink-0 text-[length:var(--font-caption)] text-(--em-foreground-muted)">{aside}</span> : null}
      </span>
      <span className="truncate text-[length:var(--font-caption)] text-(--em-foreground-muted)">{detail}</span>
    </span>
  );
}

/** The card beside a hovered row: the expert with its three quick prompts. */
function ExpertPreviewCard({ expert }: { expert: Expert }) {
  const { translate } = useSessionMessages();
  return (
    <div data-testid="composer-expert-preview">
      <div className="flex items-center gap-3">
        <ExpertAvatar expert={expert} size={40} />
        <div className="min-w-0">
          {/* A name is read whole: up to two lines, never cut on the first. */}
          <div className="line-clamp-2 break-words text-[length:var(--font-title)] font-semibold" data-testid="composer-expert-preview-name">{expert.name}</div>
          <div className="truncate text-[length:var(--font-caption)] text-(--em-foreground-muted)">{expert.profession}</div>
        </div>
      </div>
      <div className="mb-1.5 mt-3 text-[length:var(--font-caption)] text-(--em-foreground-muted)">{translate('expert.askLike')}</div>
      {expert.quickPrompts.map((prompt) => (
        <div key={prompt} className="mt-1 flex items-center gap-2 rounded-lg bg-[var(--menu-item-hover)] px-3 py-2 text-[length:var(--font-body)]">
          <span aria-hidden className="shrink-0 text-(--em-foreground-muted)">↵</span>{prompt}
        </div>
      ))}
    </div>
  );
}
