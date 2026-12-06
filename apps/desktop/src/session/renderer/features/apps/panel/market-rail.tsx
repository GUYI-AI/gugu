import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { IconComponent } from '@/lib/icons';

/**
 * @@@market-shell - the one skeleton of the Marketplace's five sections (Agents, Apps, Connectors, Skills, Experts).
 * The tabs row, then a rail beside the content. The rail's top holds the Market/Installed switch (Skills keeps the place
 * empty), under it what narrows the list: a section's categories in the market, the devices on Installed. Above the
 * content one bar with fixed places: search, the list's own tools (Manage, grid/list), the section's Add button. A
 * section without one of them leaves its place empty, so nothing moves between sections or between Market and
 * Installed.
 *
 * What fills the rail, the search place and the tools place belongs to the part that owns its state (a market's
 * category bar, the Installed page's devices and its search, Experts' kinds and categories): it renders into the
 * place with <MarketShellSlot>. Outside a shell (a test, another page) it renders where it stands.
 */
type Slot = 'rail' | 'search' | 'tools';
type Shell = { places: Record<Slot, HTMLElement | null> };
const MarketShellContext = createContext<Shell | null>(null);

export function MarketShell({ tabs, scope, search, add, children }: {
  tabs: ReactNode;
  /** The Market/Installed switch; absent = its place stays empty (Skills has no market). */
  scope?: ReactNode;
  /** The page's own search; absent while a part puts its own in the search place. */
  search?: ReactNode;
  add?: ReactNode;
  children: ReactNode;
}) {
  const [rail, setRail] = useState<HTMLElement | null>(null);
  const [searchPlace, setSearchPlace] = useState<HTMLElement | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  // The bar and the rail stay under the tabs row while the page scrolls: they are stuck at its height.
  useLayoutEffect(() => {
    const header = head.current;
    if (!header) return;
    const observer = new ResizeObserver(() => root.current?.style.setProperty('--mk-head-h', `${header.offsetHeight}px`));
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  return (
    <MarketShellContext.Provider value={{ places: { rail, search: searchPlace, tools } }}>
      <div className="mk-shell" ref={root} data-testid="market-shell">
        <div className="mk-bar mk-market-header" ref={head}>{tabs}</div>
        <div className="mk-shell-body">
          <aside className="mk-rail">
            <div className="mk-rail-scope">{scope}</div>
            <div className="mk-rail-list" ref={setRail} />
          </aside>
          <main className="mk-shell-main">
            <div className="mk-shell-bar">
              <div className="mk-shell-search" ref={setSearchPlace}>{search}</div>
              <div className="mk-shell-tools" ref={setTools} />
              <div className="mk-shell-add">{add}</div>
            </div>
            {children}
          </main>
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

/** A list in the rail: categories, devices. */
export function MarketRailList({ label, title, children, testId }: { label: string; title?: string; children: ReactNode; testId?: string }) {
  return (
    <nav className="mk-rail-group" aria-label={label} data-testid={testId}>
      {title && <div className="mk-rail-title">{title}</div>}
      {children}
    </nav>
  );
}

/** The rail's one row, for a category and a device alike: the list rows' states (`.gg-row`), selected = `--selected`. */
export function MarketRailRow({ selected, onSelect, icon: Icon, trailing, title, testId, children }: {
  selected: boolean;
  onSelect: () => void;
  icon?: IconComponent;
  trailing?: ReactNode;
  title?: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" className="gg-row mk-rail-row" data-selected={selected || undefined}
      aria-current={selected || undefined} onClick={onSelect} title={title} data-testid={testId}>
      {Icon && <Icon className="size-4 flex-none" aria-hidden />}
      <span className="mk-rail-row-label">{children}</span>
      {trailing}
    </button>
  );
}
