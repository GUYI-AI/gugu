import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { isImeComposing } from '@/lib/ime';
import { createPortal } from 'react-dom';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { closeOnOutsidePress } from '@gugu/session-shared/open-layer';
import { ChevronDown, type IconComponent } from '@/lib/icons';
import { isDom } from '@shared/dom-realm';
import { scrollingAncestor } from '@gugu/session-ui/react/growing-list';
import { useFitInScroller } from './use-fit-in-scroller';

/**
 * @@@market-shell - the one skeleton of the Marketplace's five sections (Agents, Apps, Connectors, Skills, Experts).
 * The tabs row, then a rail beside the content that stays put while the content scrolls (@@@fit-in-scroller). The rail
 * is one list of rows: first Market and Installed (Skills has no market, so its rail starts with what comes next), then
 * what narrows the list: a section's categories in the market, the devices on Installed. The rail is one width whatever
 * it lists, so every section's content column, and the list's columns in it, are the same on Market and Installed.
 * Above the content one bar: an optional back action, then search; the list's own tools (Manage) and the section's Add button at the
 * list's end edge. A place a section does not fill takes no width.
 *
 * What fills each place belongs to the part that owns its state (a market's
 * category bar, the Installed page's devices and its search, Experts' kinds and categories): it renders into the
 * place with <MarketShellSlot>. Outside a shell (a test, another page) it renders where it stands.
 *
 * Narrow (the container queries in app-store.css): the search box gives up its width first; narrower still, the rail
 * folds into a button at the bar's start, naming the scope and the row the rail has chosen, which opens the rail
 * itself as a panel. An App's page with the market list beside it folds the rail at any width.
 */
type Slot = 'featured' | 'rail' | 'back' | 'search' | 'tools' | 'add';
type Shell = {
  places: Record<Slot, HTMLElement | null>;
  setRailLabel: (label: string | null) => void;
  closeRail: () => void;
};
const MarketShellContext = createContext<Shell | null>(null);

export function MarketShell({ tabs, scope, scopeLabel, search, add, children }: {
  tabs: ReactNode;
  /** The Market/Installed rows (<MarketRailList> of <MarketRailRow>); absent for Skills, which has no market. */
  scope?: ReactNode;
  /** Which side the switch is on, named on the folded rail's button. */
  scopeLabel?: string;
  /** The page's own search; absent while a part puts its own in the search place. */
  search?: ReactNode;
  add?: ReactNode;
  children: ReactNode;
}) {
  const [rail, setRail] = useState<HTMLElement | null>(null);
  const [featured, setFeatured] = useState<HTMLElement | null>(null);
  const [back, setBack] = useState<HTMLElement | null>(null);
  const [searchPlace, setSearchPlace] = useState<HTMLElement | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const [addPlace, setAddPlace] = useState<HTMLElement | null>(null);
  const [railLabel, setRailLabel] = useState<string | null>(null);
  const shown = useContext(SurfaceShownContext);
  const [open, setOpen] = useState(false);
  const columns = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useFitInScroller(() => columns.current, () => scrollingAncestor(columns.current), true);
  // The folded rail closes on a choice inside it, a press outside it, and Escape.
  useEffect(() => {
    if (!shown || !open || !panel.current) return;
    const doc = panel.current.ownerDocument;
    const inside = (event: PointerEvent) => [panel.current, button.current].some((part) => part?.contains(event.target as Node));
    return closeOnOutsidePress(doc, inside, () => setOpen(false));
  }, [open, shown]);
  return (
    <MarketShellContext.Provider value={{
      places: { featured, rail, back, search: searchPlace, tools, add: addPlace }, setRailLabel, closeRail: () => setOpen(false),
    }}>
      <div className="mk-shell" data-testid="market-shell" onKeyDownCapture={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || isImeComposing(event)) return;
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (!open || !button.current?.getClientRects().length) {
          // Leave the native search clear to the field, not the surrounding Sheet.
          if (isDom(event.target, 'HTMLInputElement') && event.target.type === 'search' && event.target.value) event.stopPropagation();
          return;
        }
        // Tab may have reached the search box. Dismiss the rail without blurring or clearing the query.
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }}>
        <div className="mk-bar mk-market-header">{tabs}</div>
        <div className="mk-shell-body">
          <div className="mk-shell-columns" ref={columns}>
            <div className="mk-rail-anchor">
              <aside className="mk-rail" ref={panel} data-open={open || undefined}>
                {scope}
                <div className="mk-rail-list" ref={setRail} />
              </aside>
            </div>
            <main className="mk-shell-main">
              <div className="contents" ref={setFeatured} />
              <div className="mk-shell-bar">
                {/* Only drawn where the rail is folded away (app-store.css); it opens the rail over the content. */}
                <button type="button" className="mk-rail-button" ref={button} aria-expanded={open}
                  onClick={() => setOpen((was) => !was)} data-testid="market-rail-button">
                  {scopeLabel && <span className="mk-rail-button-scope">{scopeLabel}</span>}
                  <span className="mk-rail-button-value">{railLabel}</span>
                  <ChevronDown className="size-4 flex-none" aria-hidden />
                </button>
                <div className="mk-shell-back contents" ref={setBack} />
                <div className="mk-shell-search" ref={setSearchPlace}>{search}</div>
                <div className="mk-shell-tools" ref={setTools} />
                <div className="mk-shell-add" ref={setAddPlace}>{add}</div>
              </div>
              {children}
            </main>
          </div>
        </div>
      </div>
    </MarketShellContext.Provider>
  );
}

/** Renders `children` in the shell's `slot`. */
export function MarketShellSlot({ slot, children }: { slot: Slot; children: ReactNode }) {
  const shell = useContext(MarketShellContext);
  if (!shell) return <>{children}</>;
  const place = shell.places[slot];
  return place ? createPortal(children, place) : null;
}

/** A list in the rail: Market/Installed, a section's kinds, categories, devices. */
export function MarketRailList({ label, title, children, testId }: { label: string; title?: string; children: ReactNode; testId?: string }) {
  return (
    <nav className="mk-rail-group" aria-label={label} data-testid={testId}>
      {title && <div className="mk-rail-title">{title}</div>}
      {children}
    </nav>
  );
}

/** The rail's one row, for a category and a device alike: the list rows' states (`.gg-row`), selected = `--selected`. */
export function MarketRailRow({ selected, onSelect, icon: Icon, trailing, title, testId, label, children }: {
  selected: boolean;
  onSelect: () => void;
  icon?: IconComponent;
  trailing?: ReactNode;
  title?: string;
  testId?: string;
  /** What the folded rail's button names while this row is the chosen one; defaults to `title`. Without either the row
   *  names nothing there (Market/Installed: the button names those with `scopeLabel`). */
  label?: string;
  children: ReactNode;
}) {
  const shell = useContext(MarketShellContext);
  const name = label ?? title;
  useEffect(() => {
    if (!shell || !selected || name === undefined) return;
    shell.setRailLabel(name);
  }, [shell, selected, name]);
  // Slotted rows bubble through their portal source in React, bypassing the aside.
  return (
    <button type="button" className="gg-row mk-rail-row" data-selected={selected || undefined}
      aria-current={selected || undefined} onClick={() => { onSelect(); shell?.closeRail(); }} title={title} data-testid={testId}>
      {Icon && <Icon className="size-4 flex-none" aria-hidden />}
      <span className="mk-rail-row-label">{children}</span>
      {trailing}
    </button>
  );
}
