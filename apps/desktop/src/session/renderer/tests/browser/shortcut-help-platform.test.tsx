import { act } from 'react';
import { userEvent } from '@vitest/browser/context';
import KeyboardSettingsCard from '@renderer/features/settings/components/KeyboardSettingsCard';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ update: vi.fn(), toast: vi.fn() }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: host.toast }));
vi.mock('@renderer/features/settings/use-terminal-enabled', async importOriginal => ({
  ...await importOriginal<typeof import('@renderer/features/settings/use-terminal-enabled')>(),
  useTerminalEnabled: () => ({ state: 'value', value: false }),
}));
vi.mock('@renderer/features/settings/use-app-settings-key', async () => {
  const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble');
  return { useAppSettingsKey: () => fakeAppSettings({}, { update: host.update }) };
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  host.update.mockClear();
  host.toast.mockClear();
});

it('records a chord for an in-app shortcut', async () => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  cleanup = async () => { await act(async () => root.unmount()); container.remove() };
  await act(async () => root.render(<KeyboardSettingsCard />));
  const record = container.querySelector<HTMLButtonElement>('[data-command-id="app.library"] button.justify-end')!;
  await userEvent.click(record);
  await userEvent.keyboard('{Control>}{Shift>}{F11}{/Shift}{/Control}');
  expect(host.update).toHaveBeenCalledWith({ 'app.library': expect.stringContaining('F11') });
  expect(host.toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ description: expect.stringContaining('F11') }));
});
