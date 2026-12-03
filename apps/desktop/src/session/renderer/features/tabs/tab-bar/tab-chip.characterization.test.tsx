// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TabChip } from './tab-chip';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function mount(width: number, props: Partial<ComponentProps<typeof TabChip>>) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(width);
  await act(async () => root.render(<TabChip label="Project" isActive={false}
    preSlot={<span data-testid="icon" />} markSlot={<span data-testid="mark" />}
    actionSlot={<button type="button">Split</button>} onClose={vi.fn()} {...props} />));
  return host.querySelector<HTMLElement>('[data-tab-label="Project"]')!;
}

it('keeps an inactive icon-only tab switchable with its status and without a close button', async () => {
  const tab = await mount(52, { statusSlot: <span data-testid="status" /> });
  expect(tab.dataset.tabDensity).toBe('icon');
  expect(tab.title).toBe('Project');
  expect(tab.querySelector('[data-testid="icon"]')).not.toBeNull();
  expect(tab.querySelector('[data-testid="status"]')).not.toBeNull();
  expect(tab.querySelector('[data-testid="mark"]')).toBeNull();
  expect(tab.querySelector('button')).toBeNull();
});

it('keeps an active icon-only tab closable without firing the tab activation handler', async () => {
  const onClose = vi.fn();
  const onClick = vi.fn();
  const tab = await mount(52, { isActive: true, onClose, onClick, closeLabel: 'Close project' });
  const close = tab.querySelector<HTMLButtonElement>('button[aria-label="Close project"]')!;
  expect(close.closest('[data-tab-close-floating]')).not.toBeNull();
  await act(async () => close.click());
  expect(onClose).toHaveBeenCalledOnce();
  expect(onClick).not.toHaveBeenCalled();
});

it.each([[112, 'compact', true], [180, 'full', false]] as const)(
  'keeps the project label at width %s and shows the split action only at full width',
  async (width, density, floats) => {
    const tab = await mount(width, { hint: 'remote' });
    expect(tab.dataset.tabDensity).toBe(density);
    expect(tab.textContent).toContain('Project');
    expect(tab.textContent).toContain('remote');
    expect(tab.textContent?.includes('Split')).toBe(density === 'full');
    expect(Boolean(tab.querySelector('[data-tab-close-floating]'))).toBe(floats);
  },
);
