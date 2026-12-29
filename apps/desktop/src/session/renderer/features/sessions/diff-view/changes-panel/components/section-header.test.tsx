// @vitest-environment jsdom
import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createReactHarness } from '../../../../../../../../../../tests/support/testHarness';
import { SectionHeader } from './section-header';

vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));

const draw = async (count: number, onToggleCollapsed = () => {}) => {
  const harness = createReactHarness();
  await harness.render(createElement(SectionHeader, { label: 'Changed', count, collapsed: false, selectionState: 'none', onToggleAll: () => {}, onToggleCollapsed }));
  return harness;
};

it('offers to pick every file only when there are files', async () => {
  const some = await draw(3);
  expect(some.container.querySelector('[role="checkbox"]')).not.toBeNull();
  some.cleanup();
  const none = await draw(0);
  expect(none.container.querySelector('[role="checkbox"]')).toBeNull();
  none.cleanup();
});

it('folds from its name, and says whether it is open', async () => {
  const fold = vi.fn();
  const harness = await draw(3, fold);
  const button = harness.container.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  expect(button.getAttribute('aria-expanded')).toBe('true');
  button.click();
  expect(fold).toHaveBeenCalledOnce();
  harness.cleanup();
});
