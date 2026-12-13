import { expect, it, vi } from 'vitest';
import { hostCatalog } from '../../../../../shared/host-localization';

const seam = vi.hoisted(() => ({ mode: vi.fn(), record: vi.fn() }));
vi.mock('@main/core/sessions/record-live-session-setting', () => ({ recordLiveSessionSetting: seam.record }));
vi.mock('@main/core/sessions/live-model-switch', () => ({}));
vi.mock('@main/core/sessions/platform-model-selection', () => ({}));
vi.mock('@main/core/sessions/getSessions', () => ({}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@gugu/session-wire', async importOriginal => ({
  ...(await importOriginal<typeof import('@gugu/session-wire')>()),
  ReplicaState: class {
    constructor(private readonly value: unknown) {}
    current() { return this.value; }
    dispose() {}
  },
}));
vi.mock('@main/core/acp/runtime-process/host', () => ({
  peekAcpRuntimeClient: async () => ({
    sessions: { state: () => ({ s: { lifecycle: 'ready' } }) },
    session: { state: () => ({ modeOptions: { selected: 'build', available: [{ id: 'full-access', name: 'Full' }] } }) },
    setModeOption: seam.mode,
  }),
}));
vi.mock('@main/core/host-copy', () => ({ sessionHostCopy: () => hostCatalog('en-US').sessionHost }));

it('tells a remote caller to confirm launch-bound permission changes on the host without changing other replies', async () => {
  const { setSessionOption } = await import('./live-options');
  const input = { conversationId: 's', dimension: 'mode' as const, value: 'full-access' };
  const reply = { status: 'restart_required', requestedValue: input.value, channel: 'reload-session' };
  seam.mode.mockResolvedValueOnce({ success: true, data: { ...reply, launchPermissions: true } });
  await expect(setSessionOption(input)).rejects.toMatchObject({ code: 'set_option_failed', message: /confirm.*restart/i });
  seam.mode.mockResolvedValueOnce({ success: true, data: reply });
  await expect(setSessionOption(input)).resolves.toMatchObject({ mode: { selected: 'build' } });
  expect(seam.record).not.toHaveBeenCalled();
});
