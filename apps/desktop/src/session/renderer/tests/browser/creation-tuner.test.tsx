import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { expect, it, vi } from 'vitest';
import CreationTuner from '@renderer/features/sessions/creation-tuner';

it('keeps separate designs across mounts and exports only the active design', async () => {
  const host = document.createElement('section');
  host.dataset.testid = 'new-agent-creation';
  document.body.append(host);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const render = () => {
    const root = createRoot(host);
    flushSync(() => root.render(<CreationTuner />));
    return root;
  };
  let root = render();
  const click = (label: string) => flushSync(() => [...host.querySelectorAll('button')].find(b => b.textContent === label)!.click());
  const width = () => host.style.getPropertyValue('--t-box');
  function adjust(n: number) {
    const slider = host.querySelector<HTMLInputElement>('input[aria-label="整体宽度"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, String(n));
    flushSync(() => slider.dispatchEvent(new Event('input', { bubbles: true })));
  }
  try {
    expect(host.style.getPropertyValue('--t-height')).toBe('46px');
    expect(host.style.getPropertyValue('--t-buttonHeight')).toBe('41px');
    expect(host.style.getPropertyValue('--t-radius')).toBe('24px');
    adjust(820);
    expect(width()).toBe('820px');
    click('保存到 A');
    click('B');
    adjust(680);
    click('保存到 B');
    click('重置');
    expect(host.style.getPropertyValue('--t-width')).toBe('610px');
    expect(width()).toBe('570px');
    root.unmount();
    root = render();
    click('A ·');
    expect(width()).toBe('820px');
    click('B ·');
    expect(width()).toBe('680px');
    click('隐藏');
    expect(width()).toBe('680px');
    click('调节设计');
    click('复制设计参数');
    await Promise.resolve();
    expect(JSON.parse(writeText.mock.calls[0][0])).toMatchObject({ values: { box: 680 } });
    expect(JSON.parse(writeText.mock.calls[0][0])).not.toHaveProperty('avatar');
  } finally {
    root.unmount();
    host.remove();
    Reflect.deleteProperty(navigator, 'clipboard');
    localStorage.removeItem('gugu.dev.creation-design.v1');
    localStorage.removeItem('gugu.dev.creation-design.v1.hidden');
  }
});
