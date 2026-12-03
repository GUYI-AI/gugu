// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ selected: 'previous-device' }));
vi.mock('@renderer/features/remote-hosts/device-scope-store', () => ({
  LOCAL_DEVICE_SCOPE: 'local', settingsDeviceStore: { select: (id: string) => { state.selected = id; } },
}));
vi.mock('@/mobile/navigateMobile', () => ({ navigateMobile: vi.fn() }));
vi.mock('@/lib/deviceActionsIntent', () => ({ deviceRecoveryTarget: { set: vi.fn() } }));
vi.mock('@/lib/retiredAssistantRoutes', () => ({ openRetiredAssistantPage: vi.fn() }));
vi.mock('@/components/settings/settings-focus', () => ({ requestSettingsFocus: vi.fn() }));
import { useOpenSettingsSection } from '@/layouts/mainLayout/useOpenSettingsSection';
import { openShellSettings } from '@renderer/lib/open-shell-settings';
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('selects the session device before opening model settings and preserves it for unrelated settings links', async () => {
  const root = createRoot(document.createElement('div'));
  const opened: string[] = [];
  function Settings() {
    useOpenSettingsSection({ mobile: false, setActiveTab: vi.fn(), setSettingsModalOpen: (open) => { if (open) opened.push(state.selected); },
      setSettingsSection: vi.fn(), setSettingsPane: vi.fn(), setAddCustomModel: vi.fn(), settingsLinkedRef: { current: false } });
    return null;
  }
  try {
    await act(async () => root.render(<Settings />));
    await act(async () => openShellSettings('model', undefined, 'remote-device'));
    expect(opened.at(-1)).toBe('remote-device');
    await act(async () => openShellSettings('model', undefined, null));
    expect(opened.at(-1)).toBe('local');
    await act(async () => openShellSettings('devices'));
    expect(opened.at(-1)).toBe('local');
  } finally { await act(async () => root.unmount()); }
});
