import { useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, LayoutGrid, UserRound, ArrowUp, ArrowDown, Search } from '@/lib/icons';
import { cn } from '@/lib/cn';
import { DropdownMenu, MenuItem } from '@/components/ui/Menu';
import { useUiPopupZIndex, useUiPortalContainer } from '@gugu/session-ui/react/primitives';
import { ExpertAvatar } from '@/components/ExpertAvatar';
import { useReplica, valueOf } from '@/lib/replica';
import { expertCatalog, expertMatches, localizedCatalog, usedFirst, type Expert, type ExpertCatalog } from '@/lib/experts';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { sessionComposerTrayTriggerClassName } from './session-composer-styles';

// Only the row under the pointer or the keys is lit (the menu's own highlight); the chosen one has its check.
// `group`: the lit row shows its ↵.
const row = 'group';

export function useExpertCatalog(): ExpertCatalog | undefined {
  return useLocalizedCatalog(valueOf(useReplica(expertCatalog, [])));
}

/** The catalog in the reader's UI language (`localizedCatalog`). */
export function useLocalizedCatalog(catalog: ExpertCatalog | undefined): ExpertCatalog | undefined {
  const { locale } = useSessionMessages();
  return useMemo(() => catalog && localizedCatalog(catalog, locale), [catalog, locale]);
}

/** A team's lead and members, in that order, as the catalog has them. */
export function teamPeople(catalog: ExpertCatalog, team: Expert): Expert[] {
  return [team.teamLeadId, ...team.teamMemberIds].flatMap((id) => {
    const person = id ? catalog.byId[id] : undefined;
    return person ? [person] : [];
  });
}

/**
 * An expert's face; a team's is its lead's, large, then `members` of its members small beside it (the market page's
 * team head drawn small; `memberSize` overrides that, as in the chip, where a small face would vanish). `ring` is the
 * surface it sits on: each member's face is cut from the one before by it.
 */
export function ExpertFace({ catalog, expert, size, members = 2, memberSize, ring = 'var(--menu-bg)' }: {
  catalog: ExpertCatalog; expert: Expert; size: number; members?: number; memberSize?: number; ring?: string;
}) {
  if (expert.kind === 'expert') return <ExpertAvatar expert={expert} size={size} />;
  const [lead, ...rest] = teamPeople(catalog, expert);
  const small = memberSize ?? Math.round(size * 0.56);
  return (
    <span className="inline-flex shrink-0 items-end">
      {lead ? <ExpertAvatar expert={lead} size={size} /> : null}
      {rest.slice(0, members).map((person) => (
        <span key={person.id} className="-ms-1.5 rounded-full" style={{ boxShadow: `0 0 0 1.5px ${ring}` }}>
          <ExpertAvatar expert={person} size={small} />
        </span>
      ))}
    </span>
  );
}

/**
 * 「不用专家 ⌄」 beside the folder picker on a new-agent composer (owner 05:21 design): which expert, or which expert team,
 * the agent is created carrying. The menu lists every expert (used ones first) under two tabs, a search over name,
 * profession, category, description and tags, and 「不用专家」 first, the default. Hovering a row shows its card beside it:
 * an expert's three quick prompts, a team's members.
 */
export function ComposerExpertPicker({ choice, onPick, teams = true, onOpenMarket, disabled }: {
  choice: Expert | null;
  onPick: (choice: Expert | null) => void;
  /** Whether teams can be picked here. */
  teams?: boolean;
  /** 「去市场找更多」: the market's expert tab. */
  onOpenMarket: () => void;
  disabled?: boolean;
}) {
  const { translate } = useSessionMessages();
  const catalog = useExpertCatalog();
  const [kind, setKind] = useState<'expert' | 'team'>('expert');
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState<{ expert: Expert; top: number; left: number } | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const portal = useUiPortalContainer();
  const cardZ = useUiPopupZIndex('var(--z-menu)');
  const categoryLabel = (category: Expert['category']) => translate(`expert.category.${category}` as 'expert.category.engineering');
  const rows = useMemo(() => {
    if (!catalog) return [];
    return usedFirst(catalog, catalog.experts.filter((expert) => expert.kind === kind && expertMatches(catalog, expert, query, categoryLabel)));
  }, [catalog, kind, query]);
  const counts = useMemo(() => ({
    expert: catalog?.experts.filter((expert) => expert.kind === 'expert').length ?? 0,
    team: catalog?.experts.filter((expert) => expert.kind === 'team').length ?? 0,
  }), [catalog]);
  // The choice as the catalog has it now, in the UI language of this moment.
  const chosen = choice && (catalog?.byId[choice.id] ?? choice);
  // The row under the pointer or the keyboard highlight: its card beside the menu, its top edge on the row's.
  const previewOf = (target: HTMLElement) => {
    const row = target.closest<HTMLElement>('[role^="menuitem"]');
    const id = row?.querySelector<HTMLElement>('[data-expert-id]')?.dataset.expertId;
    const expert = id ? catalog?.byId[id] : undefined;
    const popup = popupRef.current?.getBoundingClientRect();
    if (!row || !expert || !popup) { if (row) setPreview(null); return; }
    if (preview?.expert.id === expert.id) return;
    setPreview({ expert, top: row.getBoundingClientRect().top, left: popup.right + 8 });
  };

  return (
    <DropdownMenu.Root onOpenChange={(open) => { if (!open) { setPreview(null); setQuery(''); } }}>
      <DropdownMenu.Trigger className={`${sessionComposerTrayTriggerClassName} max-w-[45%]`} data-testid="composer-expert-trigger" aria-label={translate('expert.choose')} disabled={disabled}>
        {chosen && catalog ? <ExpertFace catalog={catalog} expert={chosen} size={14} members={1} memberSize={14} /> : <UserRound className="size-3 shrink-0" aria-hidden />}
        <span className="truncate">{chosen ? chosen.name : translate('expert.none')}</span>
        <ChevronDown className="size-3 shrink-0" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content ref={popupRef} side="top" align="start" className="flex w-[400px] max-w-[calc(100vw-2rem)] flex-col !p-0"
        style={{ maxHeight: 'min(var(--available-height), 560px)' }} data-testid="composer-expert-menu">
        {teams ? (
          <div className="flex gap-1 px-2 pt-2" role="tablist">
            {(['expert', 'team'] as const).map((value) => (
              <button key={value} type="button" role="tab" aria-selected={kind === value}
                className={cn('rounded-md px-3 py-1 text-[length:var(--font-body)] text-(--em-foreground-muted)',
                  kind === value && 'bg-(--em-surface-base-hover) font-medium text-(--em-foreground)')}
                onClick={() => { setKind(value); setPreview(null); }} data-testid={`composer-expert-tab-${value}`}>
                {translate(value === 'expert' ? 'expert.tabExperts' : 'expert.tabTeams')}
                <span className="ms-1 text-(--em-foreground-muted)">{counts[value]}</span>
              </button>
            ))}
          </div>
        ) : null}
        <label className="mx-1 flex items-center gap-2 border-b border-[var(--border)] px-3 py-2">
          <Search size={14} aria-hidden className="shrink-0 text-[var(--menu-icon)]" />
          <input value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (!['Escape', 'Tab', 'ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) event.stopPropagation(); }}
            placeholder={translate(kind === 'expert' ? 'expert.searchExperts' : 'expert.searchTeams')}
            aria-label={translate(kind === 'expert' ? 'expert.searchExperts' : 'expert.searchTeams')}
            className="min-w-0 flex-1 bg-transparent text-[length:var(--font-body)] text-inherit outline-none placeholder:text-[var(--menu-icon)]"
            data-testid="composer-expert-search" />
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto p-1" onScroll={() => setPreview(null)}
          onMouseOver={(event) => previewOf(event.target as HTMLElement)} onFocusCapture={(event) => previewOf(event.target as HTMLElement)}>
          {!query.trim() ? (
            <MenuItem className={row} checked={chosen === null} onClick={() => onPick(null)} data-testid="composer-expert-none">
              <span className="flex items-center gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-full border border-[var(--border)] text-(--em-foreground-muted)"><UserRound size={14} aria-hidden /></span>
                <TwoLines title={translate('expert.none')} detail={translate('expert.noneHint')} />
              </span>
            </MenuItem>
          ) : null}
          {catalog ? rows.map((expert) => (
            <MenuItem key={expert.id} className={row} checked={chosen?.id === expert.id} onClick={() => onPick(expert)}
              data-testid="composer-expert-row">
              <span className="flex w-full min-w-0 items-center gap-3" data-expert-id={expert.id}>
                <ExpertFace catalog={catalog} expert={expert} size={32} />
                <TwoLines title={expert.name} aside={expert.kind === 'team' ? translate('expert.leadAndMembers', { count: String(expert.teamMemberIds.length) }) : expert.profession} detail={expert.description} />
                <Key className="ms-auto hidden size-6 rounded-md bg-[var(--menu-bg)] group-data-[highlighted]:inline-grid">↵</Key>
              </span>
            </MenuItem>
          )) : null}
          {catalog && query.trim() && !rows.length ? (
            <div className="px-3 py-6 text-center text-[length:var(--font-body)] text-(--em-foreground-muted)">
              <div className="font-medium text-(--em-foreground)">{translate('expert.noResults', { query: query.trim() })}</div>
              <div>{translate('expert.tryOther')}</div>
            </div>
          ) : null}
        </div>
        <div className="flex items-center gap-2 border-t border-[var(--border)] px-3 py-2 text-[length:var(--font-caption)] text-(--em-foreground-muted)">
          <MenuItem className="!h-auto !min-h-0 !px-1 !py-px text-[length:var(--font-caption)] text-(--em-foreground-muted)" icon={<LayoutGrid size={12} aria-hidden />} onClick={onOpenMarket} data-testid="composer-expert-market">
            {translate('expert.toMarket')}
          </MenuItem>
          <span className="ms-auto flex shrink-0 items-center gap-1 whitespace-nowrap"><Key><ArrowUp size={10} /></Key><Key><ArrowDown size={10} /></Key>{translate('expert.keysSelect')}</span>
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap"><Key>↵</Key>{translate('expert.keysConfirm')}</span>
        </div>
        {preview && catalog && portal ? createPortal(
          <ExpertPreviewCard catalog={catalog} expert={preview.expert} style={{ position: 'fixed', top: preview.top, left: preview.left, zIndex: cardZ }} />,
          portal,
        ) : null}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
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

/** The card beside a hovered row: an expert with its three quick prompts, a team with its people and their professions. */
function ExpertPreviewCard({ catalog, expert, style }: { catalog: ExpertCatalog; expert: Expert; style: React.CSSProperties }) {
  const { translate } = useSessionMessages();
  return (
    <div className="gg-menu-surface w-[300px] rounded-xl border border-[var(--border)] bg-[var(--menu-bg)] p-4 text-[var(--menu-fg)] shadow-[var(--shadow-popover)]"
      style={style} data-testid="composer-expert-preview">
      <div className="flex items-center gap-3">
        <ExpertFace catalog={catalog} expert={expert} size={40} members={3} />
        <div className="min-w-0">
          {/* A name is read whole: up to two lines (an English team's name runs long), never cut on the first. */}
          <div className="line-clamp-2 break-words text-[length:var(--font-title)] font-semibold" data-testid="composer-expert-preview-name">{expert.name}</div>
          <div className="truncate text-[length:var(--font-caption)] text-(--em-foreground-muted)">
            {expert.kind === 'team' ? translate('expert.leadAndMembers', { count: String(expert.teamMemberIds.length) }) : expert.profession}
          </div>
        </div>
      </div>
      {expert.kind === 'expert' ? (
        <>
          <div className="mb-1.5 mt-3 text-[length:var(--font-caption)] text-(--em-foreground-muted)">{translate('expert.askLike')}</div>
          {expert.quickPrompts.map((prompt) => (
            <div key={prompt} className="mt-1 flex items-center gap-2 rounded-lg bg-[var(--menu-item-hover)] px-3 py-2 text-[length:var(--font-body)]">
              <span aria-hidden className="shrink-0 text-(--em-foreground-muted)">↵</span>{prompt}
            </div>
          ))}
        </>
      ) : (
        <>
          <div className="mb-1.5 mt-3 text-[length:var(--font-caption)] text-(--em-foreground-muted)">{translate('expert.members')}</div>
          {teamPeople(catalog, expert).map((person, index) => (
            <div key={person.id} className="flex items-center gap-3 py-2 text-[length:var(--font-body)]">
              <ExpertAvatar expert={person} size={24} />
              {/* The name whole; where the row is short, the grey profession after it gives way first. */}
              <span className="shrink-0 whitespace-nowrap" data-testid="composer-expert-preview-member">{person.name}</span>
              <span className="min-w-0 truncate text-[length:var(--font-caption)] text-(--em-foreground-muted)">{person.profession}</span>
              {index === 0 ? <span className="ms-auto shrink-0 rounded bg-[var(--menu-item-hover)] px-2 text-[length:var(--font-caption)] text-(--em-foreground-muted)">{translate('expert.lead')}</span> : null}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
