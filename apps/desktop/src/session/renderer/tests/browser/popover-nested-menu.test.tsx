/**
 * A menu opened from inside a popover (the right-click menu of an App in my menu) is drawn above that popover and takes the
 * click. The popover declares its layer, as a sheet does, so what opens from it stacks one above (useUiPopupZIndex); without
 * that the menu fell back to --z-menu, under --z-popover: open, focusable by keyboard, unreachable by pointer.
 * The criterion is what is under the pointer at the item's center (`elementFromPoint`).
 */
import { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { Popover } from '@/components/ui/Popover';
import { Menu, MenuItem } from '@/components/ui/Menu';
import { Sheet } from '@/components/ui/Sheet';
import { Popover as SessionPopover, PopoverContent, PopoverTrigger } from '@renderer/lib/ui/popover';
import '@/styles/tokens.css';
import '@renderer/index.css';

let root: Root | undefined;
const els: HTMLElement[] = [];
afterEach(() => { root?.unmount(); root = undefined; for (const el of els.splice(0)) el.remove(); });

function mount(node: React.ReactNode) {
  const host = document.createElement('div');
  host.className = 'gugu-skin emlight';
  document.body.append(host); els.push(host);
  root = createRoot(host);
  root.render(node);
}

/** A row inside the popover whose right click opens a Menu at the pointer, as MeMenu's DockItem does. */
function RowWithMenu({ onQuit }: { onQuit: () => void }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return <>
    <div data-testid="row" style={{ height: 160 }} onContextMenu={(e) => { e.preventDefault(); setAt({ x: e.clientX, y: e.clientY }) }}>App</div>
    {at && <Menu x={at.x} y={at.y} onClose={() => setAt(null)}>
      <MenuItem onClick={onQuit} data-testid="quit">Quit</MenuItem>
    </Menu>}
  </>;
}

const centerHit = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); };

async function rightClickThenQuit(onQuit: ReturnType<typeof vi.fn>) {
  const row = await vi.waitFor(() => { const el = document.querySelector<HTMLElement>('[data-testid="row"]'); if (!el) throw new Error('no row'); return el });
  const r = row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
  const quit = await vi.waitFor(() => { const el = document.querySelector<HTMLElement>('[data-testid="quit"]'); if (!el?.getBoundingClientRect().width) throw new Error('no menu'); return el });
  expect(quit.contains(centerHit(quit))).toBe(true);
  await userEvent.click(quit);
  await vi.waitFor(() => expect(onQuit).toHaveBeenCalled());
}

it('a menu opened in the desktop Popover is above it and clickable', async () => {
  await page.viewport(1280, 900);
  const onQuit = vi.fn();
  mount(<Popover.Root open>
    <Popover.Trigger>me</Popover.Trigger>
    <Popover.Portal><Popover.Positioner side="bottom" align="start">
      <Popover.Popup style={{ width: 320, height: 240, background: 'white' }}><RowWithMenu onQuit={onQuit} /></Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>);
  await rightClickThenQuit(onQuit);
});

it('a menu opened in the session PopoverContent is above it and clickable', async () => {
  await page.viewport(1280, 900);
  const onQuit = vi.fn();
  mount(<SessionPopover open>
    <PopoverTrigger>me</PopoverTrigger>
    <PopoverContent style={{ width: 320, height: 240 }}><RowWithMenu onQuit={onQuit} /></PopoverContent>
  </SessionPopover>);
  await rightClickThenQuit(onQuit);
});

it('a sheet opened in the desktop Popover (a share dialog from a profile card) is above it and clickable', async () => {
  await page.viewport(1280, 900);
  const onDownload = vi.fn();
  function Card() {
    const [sharing, setSharing] = useState(false);
    return <>
      <button type="button" data-testid="share" onClick={() => setSharing(true)}>Share</button>
      {sharing && <Sheet ariaLabel="share" onClose={() => setSharing(false)}><button type="button" data-testid="download" onClick={onDownload}>Download</button></Sheet>}
    </>;
  }
  mount(<Popover.Root open>
    <Popover.Trigger>me</Popover.Trigger>
    <Popover.Portal><Popover.Positioner side="bottom" align="start">
      <Popover.Popup style={{ width: 1200, height: 800, background: 'white' }}><Card /></Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>);
  await userEvent.click(await vi.waitFor(() => { const el = document.querySelector<HTMLElement>('[data-testid="share"]'); if (!el) throw new Error('no card'); return el }));
  const download = await vi.waitFor(() => { const el = document.querySelector<HTMLElement>('[data-testid="download"]'); if (!el?.getBoundingClientRect().width) throw new Error('no sheet'); return el });
  expect(download.contains(centerHit(download))).toBe(true);
  await userEvent.click(download);
  expect(onDownload).toHaveBeenCalled();
});
