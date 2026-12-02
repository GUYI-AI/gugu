import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { act } from 'react';
import { ContentMenu } from '@/components/ContentMenu';
import type { ContentContextMenu } from '@/session/shared/content-context-menu';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';

let harness: ReturnType<typeof createReactHarness>;
beforeEach(() => page.viewport(390, 844));
afterEach(() => { harness?.cleanup(); document.getSelection()?.removeAllRanges(); });

async function openSelectedTextMenu() {
  harness = createReactHarness();
  const previous = <p data-testid="previous" style={{ position: 'absolute', top: 120, left: 24 }}>Previous message words</p>;
  const text = <p data-testid="sample" style={{ margin: '240px 24px 0', width: 300, font: '16px/1.6 sans-serif' }}>The harbor stirred at dawn.</p>;
  await harness.render(<>{previous}{text}</>);
  const node = harness.container.querySelector('[data-testid="sample"]')!.firstChild!;
  const range = document.createRange(); range.setStart(node, 4); range.setEnd(node, 10);
  const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  const rect = range.getBoundingClientRect();
  const menu: ContentContextMenu & { selectionRange: Range } = {
    requestId: 'selected-text', x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
    items: [{ id: 'copy', label: 'Copy selected text' }], selectionRange: range.cloneRange(),
  };
  const onAction = vi.fn(), onClose = vi.fn();
  const focusedBefore = document.activeElement;
  await harness.render(<>{previous}{text}<ContentMenu menu={menu} onClose={onClose} onAction={onAction} /></>);
  await until('copy menu is visible', () => !!document.querySelector('[role="menu"]'));
  await until('copy menu position is resolved', () => !!(document.querySelector('[role="menu"]')!.parentElement!.style.getPropertyValue('--anchor-width')));
  return { selection, node, focusedBefore, onAction, onClose, rect };
}

it('keeps the native text selection and focus when the copy menu opens', async () => {
  const { selection, focusedBefore } = await openSelectedTextMenu();
  expect(selection.toString()).toBe('harbor');
  expect(document.activeElement).toBe(focusedBefore);
});

it('leaves the fixed endpoint hittable when the selected range changes', async () => {
  const { selection, node } = await openSelectedTextMenu();
  const endpointIsText = () => {
    const caret = document.createRange(); caret.setStart(node, 10); caret.collapse(true);
    const rect = caret.getBoundingClientRect();
    return document.elementFromPoint(rect.x - 1, rect.y + rect.height / 2)?.closest('p') === node.parentElement;
  };
  expect(endpointIsText()).toBe(true);
  const previous = harness.container.querySelector('[data-testid="previous"]')!;
  await act(async () => selection.setBaseAndExtent(node, 10, previous.firstChild!, 0));
  await until('menu follows the cross-message selection', () => document.querySelector('[role="menu"]')!.getBoundingClientRect().bottom < previous.getBoundingClientRect().top);
  expect(endpointIsText()).toBe(true);
  expect(selection.toString()).toContain('Previous message words');
});

it('keeps the copy action available and preserves the adjusted selection on press', async () => {
  const { selection, node, onAction } = await openSelectedTextMenu();
  const popup = document.querySelector('[role="menu"]')!;
  expect(getComputedStyle(popup.querySelector('[role="menuitem"]')!).fontWeight).toBe(getComputedStyle(popup).fontWeight);
  await act(async () => selection.setBaseAndExtent(node, 0, node, 10));
  await act(async () => page.getByRole('menuitem', { name: 'Copy selected text' }).click());
  expect(onAction).toHaveBeenCalledWith('copy');
  expect(selection.toString()).toBe('The harbor');
});

it('dismisses the menu when the selection moves to a different message', async () => {
  const { selection, onAction, onClose } = await openSelectedTextMenu();
  const unrelated = harness.container.querySelector('[data-testid="previous"]')!.firstChild!;
  await act(async () => selection.setBaseAndExtent(unrelated, 0, unrelated, 8));
  await until('menu is dismissed for an unrelated selection', () => onClose.mock.calls.length > 0);
  expect(selection.toString()).toBe('Previous');
  expect(onAction).not.toHaveBeenCalled();
});

it('keeps endpoints available for a viewport-spanning range', async () => {
  const { selection, node } = await openSelectedTextMenu();
  const previous = harness.container.querySelector<HTMLElement>('[data-testid="previous"]')!;
  const sample = harness.container.querySelector<HTMLElement>('[data-testid="sample"]')!;
  const beforeTop = document.querySelector('[role="menu"]')!.getBoundingClientRect().top;
  await act(async () => {
    previous.style.top = '0px'; sample.style.marginTop = '780px';
    selection.setBaseAndExtent(node, 10, previous.firstChild!, 0);
  });
  await until('tall selection repositioned', () => Math.abs(document.querySelector('[role="menu"]')!.getBoundingClientRect().top - beforeTop) > 1);
  const popup = document.querySelector('[role="menu"]')!.getBoundingClientRect();
  const caret = document.createRange(); caret.setStart(node, 10); caret.collapse(true);
  const endpoint = caret.getBoundingClientRect();
  expect(document.elementFromPoint(endpoint.x - 1, endpoint.y + endpoint.height / 2)?.closest('p')).toBe(node.parentElement);
  caret.setStart(previous.firstChild!, 0); caret.collapse(true);
  const first = caret.getBoundingClientRect();
  expect(document.elementFromPoint(first.x + 1, first.y + first.height / 2)?.closest('p')).toBe(previous);
  expect(popup.top).toBeGreaterThanOrEqual(0);
  expect(popup.bottom).toBeLessThanOrEqual(innerHeight);
});

it.each([390, 1100])('excludes the real selection-menu positioning layer from native hits at width %s', async width => {
  await page.viewport(width, 844);
  await openSelectedTextMenu();
  const popup = document.querySelector<HTMLElement>('[role="menu"]')!;
  const positioner = popup.parentElement!;
  const button = popup.querySelector<HTMLElement>('[role="menuitem"]')!;
  expect(getComputedStyle(positioner).userSelect).toBe('none');
  expect(getComputedStyle(positioner).getPropertyValue('-webkit-user-select')).toBe('none');
  expect(getComputedStyle(positioner).pointerEvents).toBe('none');
  expect(getComputedStyle(popup).pointerEvents).toBe('auto');
  expect(getComputedStyle(button).pointerEvents).toBe('auto');
});

it.each([390, 1100])('excludes every real inside focus guard while retaining its focus mechanism at width %s', async width => {
  await page.viewport(width, 844);
  await openSelectedTextMenu();
  const popup = document.querySelector<HTMLElement>('[role="menu"]')!;
  const guards = [...popup.parentElement!.querySelectorAll<HTMLElement>('[data-base-ui-focus-guard]')];
  expect(guards.length).toBe(2);
  for (const guard of guards) {
    expect(getComputedStyle(guard).userSelect).toBe('none');
    expect(getComputedStyle(guard).getPropertyValue('-webkit-user-select')).toBe('none');
    expect(getComputedStyle(guard).pointerEvents).toBe('none');
    expect(guard.tabIndex).toBe(0);
    expect(guard.getAttribute('data-type')).toBe('inside');
  }
});

it('keeps desktop keyboard focus, Enter copy and Escape dismissal working', async () => {
  await page.viewport(1100, 844);
  const { selection, onAction, onClose } = await openSelectedTextMenu();
  const popup = document.querySelector<HTMLElement>('[role="menu"]')!;
  const button = popup.querySelector<HTMLElement>('[role="menuitem"]')!;
  const copied: string[] = [];
  onAction.mockImplementation((id: string) => { if (id === 'copy') copied.push(selection.toString()); });
  await act(async () => popup.focus());
  await act(async () => userEvent.keyboard('{Tab}'));
  expect(document.activeElement).toBe(button);
  await act(async () => userEvent.keyboard('{Enter}'));
  expect(onAction).toHaveBeenCalledWith('copy');
  expect(copied).toEqual(['harbor']);
  expect(selection.toString()).toBe('harbor');
  await act(async () => userEvent.keyboard('{Escape}'));
  expect(onClose).toHaveBeenCalled();
});

it.each(['light', 'dark'] as const)('renders the selection menu in the %s test theme', async theme => {
  const oldTheme = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.backgroundColor = 'var(--bg)';
  document.documentElement.style.color = 'var(--text-primary)';
  try {
    const { selection } = await openSelectedTextMenu();
    await act(async () => window.scrollTo(0, 0));
    const label = harness.container.appendChild(document.createElement('div'));
    label.textContent = `测试环境渲染，未经真机验证，原因：无真机\n${import.meta.env.VITE_SELECTION_SOURCE ?? 'regression test'}`;
    label.style.cssText = 'position:fixed;inset:auto 8px 8px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:var(--font-caption);user-select:none';
    const phase = import.meta.env.VITE_SELECTION_CAPTURE;
    if (phase) await page.screenshot({ path: `__screenshots__/selection-1751-${phase}-${theme}.png` });
    expect(selection.toString()).toBe('harbor');
    expect(document.querySelector('[role="menuitem"]')?.textContent).toBe('Copy selected text');
  } finally {
    if (oldTheme) document.documentElement.dataset.theme = oldTheme;
    else delete document.documentElement.dataset.theme;
    document.documentElement.style.removeProperty('background-color');
    document.documentElement.style.removeProperty('color');
  }
});
