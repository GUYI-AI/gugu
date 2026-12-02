// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TrackCut } from './pane-track-cut';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(401);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function press(handle: HTMLElement, key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  act(() => { handle.dispatchEvent(event); });
  return event.defaultPrevented;
}

it('clamps a keyboard move against the neighbour minimum and keeps equalize on the standard divider', () => {
  const onShares = vi.fn();
  const onEqualize = vi.fn();
  const items = [{ id: 'left', min: 80, node: 'Left' }, { id: 'right', min: 195, node: 'Right' }];
  act(() => root.render(<TrackCut axis="x" shares={[50, 50]} items={items} animate={false} onShares={onShares} onEqualize={onEqualize} />));
  const handle = host.querySelector<HTMLElement>('[role="separator"]')!;

  expect(handle.getAttribute('aria-orientation')).toBe('vertical');
  expect(press(handle, 'ArrowUp')).toBe(false);
  expect(press(handle, 'ArrowRight')).toBe(true);
  expect(onShares).toHaveBeenCalledExactlyOnceWith([expect.closeTo(51.25), expect.closeTo(48.75)], 400);
  act(() => { handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(onEqualize).toHaveBeenCalledOnce();
});

it('keeps a divider beside a fixed zero-share child out of focus and keyboard interaction', () => {
  const onShares = vi.fn();
  const onEqualize = vi.fn();
  const items = [{ id: 'hidden', min: 0, fixed: true, node: 'Hidden' }, { id: 'visible', min: 80, node: 'Visible' }];
  act(() => root.render(<TrackCut axis="x" shares={[0, 100]} items={items} animate={false} onShares={onShares} onEqualize={onEqualize} />));
  const handle = host.querySelector<HTMLElement>('[role="separator"]')!;

  expect(handle.tabIndex).toBe(-1);
  expect(handle.getAttribute('aria-disabled')).toBe('true');
  expect(handle.classList.contains('invisible')).toBe(true);
  expect(press(handle, 'ArrowRight')).toBe(false);
  act(() => { handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(onShares).not.toHaveBeenCalled();
  expect(onEqualize).not.toHaveBeenCalled();
});
