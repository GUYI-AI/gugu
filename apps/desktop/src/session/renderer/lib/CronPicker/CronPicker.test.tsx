// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CronPicker } from './CronPicker';

vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ locale: 'en-US', translate: (key: string) => key }),
}));
vi.mock('@/components/settings/SettingsSelect', () => ({
  Select: () => null, SelectTrigger: () => null, SelectContent: () => null, SelectValue: () => null, SelectItem: () => null,
}));

it.each(['ArrowUp', 'wheel'])('%s steps from the typed hour and blur does not overwrite it', (action) => {
  const changes: string[] = [];
  function Form() {
    const [value, setValue] = useState('20 9 * * *');
    return <CronPicker value={value} onChange={next => { changes.push(next); setValue(next); }} />;
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    act(() => { root.render(<Form />); });
    const hour = host.querySelector<HTMLInputElement>('input[aria-label="automations.cronPeriod.hour"]')!;
    hour.focus();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(hour, '17');
      hour.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      hour.dispatchEvent(action === 'wheel'
        ? new WheelEvent('wheel', { deltaY: -1, bubbles: true, cancelable: true })
        : new KeyboardEvent('keydown', { key: action, bubbles: true, cancelable: true }));
    });
    expect(hour.value).toBe('18');
    act(() => { hour.blur(); });
    expect(changes).toEqual(['20 18 * * *']);
  } finally {
    act(() => { root.unmount(); });
    host.remove();
    vi.unstubAllGlobals();
  }
});
