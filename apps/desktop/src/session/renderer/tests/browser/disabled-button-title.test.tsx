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

// GUYI-AI/gugu-dev#2724: a greyed button that says why it is greyed must show that on hover. Only an explicit
// `disabledReason` does so; a plain title (a label) leaves a disabled button out of the pointer's way as before.
it('lets the pointer reach a disabled button only when it carries a disabled reason', async () => {
  await page.viewport(800, 400);
  const view = harness = createReactHarness();
  view.container.className = 'emlight gugu-skin';
  await view.render(<div style={{ display: 'flex', gap: 24, padding: 24 }}>
    <SessionButton variant="ghost" disabled disabledReason="会话按钮的原因">终端</SessionButton>
    <SessionButton variant="ghost" disabled title="More actions">更多</SessionButton>
    <AppButton disabled disabledReason="应用按钮的原因">发送</AppButton>
    <AppButton disabled title="Next page">下一页</AppButton>
    <SessionButton variant="ghost" disabledReason="没禁用时不出现" title="标签">可用</SessionButton>
  </div>);
  for (const [name, reason] of [['终端', '会话按钮的原因'], ['发送', '应用按钮的原因']]) {
    const button = page.getByRole('button', { name, exact: true }).element();
    await expect.element(page.getByRole('button', { name, exact: true })).toBeDisabled();
    expect(button.contains(landsOn(name))).toBe(true);
    expect(button.getAttribute('title')).toBe(reason);
  }
  // A label on a disabled button is not a reason: the pointer still falls through (a row under it keeps its menu).
  for (const name of ['更多', '下一页']) {
    const button = page.getByRole('button', { name, exact: true }).element();
    expect(getComputedStyle(button).pointerEvents).toBe('none');
    expect(button.contains(landsOn(name))).toBe(false);
  }
  // An enabled button keeps its own title; the reason is only for the disabled state.
  expect(page.getByRole('button', { name: '可用', exact: true }).element().getAttribute('title')).toBe('标签');
});
