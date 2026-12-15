import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { Button as SessionButton } from '@renderer/lib/ui/button';
import { Button as AppButton } from '@/components/ui/Button';
import '@renderer/index.css';
import '@/styles/tokens.css';

let harness: ReturnType<typeof createReactHarness> | undefined;
afterEach(() => {
  harness?.cleanup();
  harness = undefined;
});

/** What a pointer resting on the middle of this button lands on. */
function landsOn(name: string): Element | null {
  const box = page.getByRole('button', { name, exact: true }).element().getBoundingClientRect();
  return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
}

// GUYI-AI/gugu-dev#2724: a greyed button's title says why it is greyed. With no pointer events it never shows on hover.
it('lets the pointer reach a disabled button that has a title, and only that one', async () => {
  await page.viewport(800, 400);
  const view = harness = createReactHarness();
  view.container.className = 'emlight gugu-skin';
  await view.render(<div style={{ display: 'flex', gap: 24, padding: 24 }}>
    <SessionButton variant="ghost" disabled title="会话按钮的原因">终端</SessionButton>
    <SessionButton variant="ghost" disabled>无原因</SessionButton>
    <AppButton disabled title="应用按钮的原因">发送</AppButton>
    <AppButton disabled>不说</AppButton>
  </div>);
  for (const name of ['终端', '发送']) {
    await expect.element(page.getByRole('button', { name, exact: true })).toBeDisabled();
    const button = page.getByRole('button', { name, exact: true }).element();
    expect(button.contains(landsOn(name))).toBe(true);
  }
  // Without a title there is nothing to read: it stays out of the pointer's way as before.
  for (const name of ['无原因', '不说']) {
    const button = page.getByRole('button', { name, exact: true }).element();
    expect(getComputedStyle(button).pointerEvents).toBe('none');
  }
});
