import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { ModelSection } from '@/components/settings/ModelSection';
import { Pane } from '@/components/ui/Pane';
import { capacitorPlatform } from '@/platform/capacitor';
import { iosPlatform } from '@/platform/ios';
import { platform } from '@/platform';
import { i18n } from '@/i18n';
import { setLocalePreference } from '@/i18n';
import { errorText } from '@renderer/features/settings/subscriptions/subscription-queries';
import { messageForUser } from '@/lib/userFacingError';
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices';
import '@/i18n/registerSettingsCatalog';
import '@/components/settings/settings.css';
import '@/components/settings/settings-content.css';
import '@/styles/tokens.css';
import '@renderer/index.css';
// Modules here read the store through app-state-ref, which app-state binds when it loads; this test loaded app-state
// only through remote-hosts-store, so load it here as before.
import '@renderer/lib/stores/app-state';

const state = vi.hoisted(() => ({ os: 'android', voice: [{ id: 'voice-fast', name: '快速转写', tagline: '' }], voiceReads: 0, config: vi.fn(), settings: vi.fn(), agents: vi.fn(), hidden: vi.fn() }));
vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>();
  const { capacitorPlatform: android } = await import('@/platform/capacitor');
  const { iosPlatform: ios } = await import('@/platform/ios');
  return { ...actual, platform: { ...actual.platform,
    get kind() { return state.os === 'desktop' ? 'electron' : 'capacitor'; },
    get capabilities() { return state.os === 'android' ? android.capabilities : state.os === 'ios' ? ios.capabilities : actual.platform.capabilities; },
  } };
});
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: (...args: unknown[]) => state.config(...args) }));
vi.mock('@renderer/lib/stores/use-agents', async original => ({ ...await original<object>(), useAgents: () => { state.agents(); return { state: 'value', value: [] }; } }));
vi.mock('@renderer/lib/ipc', async original => ({ ...await original<object>(), rpc: { appSettings: { getWithMeta: (...args: unknown[]) => state.settings(...args) } } }));
vi.mock('@/lib/agentModelReplicas', async () => {
  const { replica } = await import('@/lib/replica');
  return { platformModels: replica({ name: 'mobile-model-settings-catalog', scope: 'account', read: async () => [
    { id: 'available', displayName: '可用平台模型', enabled: true, hidden: false, requiresMembership: false },
  ] }) };
});
vi.mock('@/lib/voice/voice-models', async original => {
  const { replica } = await import('@/lib/replica');
  return { ...await original<object>(), voiceModels: replica({ name: 'mobile-model-settings-voice', scope: 'account', read: async () => (state.voiceReads++, {
    models: state.voice, default: state.voice[0]?.id ?? null,
  }) }) };
});
vi.mock('@/lib/agentModelSelection', async original => ({ ...await original<object>(), setPlatformModelHidden: (...args: unknown[]) => state.hidden(...args) }));

let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => {
  state.os = 'android'; state.voice = [{ id: 'voice-fast', name: '快速转写', tagline: '' }]; state.voiceReads = 0;
  state.config.mockReset().mockImplementation(() => { throw new Error('[session] host bridge unavailable: missing preload'); });
  state.settings.mockReset().mockImplementation(() => { throw new Error('Unexpected desktop settings read'); });
  state.agents.mockClear(); state.hidden.mockReset().mockResolvedValue(undefined);
  setLocalePreference('zh-CN'); await i18n.changeLanguage('zh-CN');
  await page.viewport(390, 844);
  document.documentElement.dataset.theme = 'light';
  harness = createReactHarness();
});
afterEach(() => { harness?.cleanup(); });

it.each(['android', 'ios'])('%s keeps one desktop guidance line, never starts desktop reads, and can still toggle platform models', async os => {
  state.os = os;
  expect((os === 'android' ? capacitorPlatform : iosPlatform).capabilities.modelSettings).toBe(false);
  // addRequested also covers a stale/deep-linked add action; it must not open an unusable dialog.
  await renderWithAppProviders(harness, <ModelSection addRequested />, { auth: { id: `mobile-models-${os}`, nickname: '测试账号', avatarUrl: '' }, contacts: {} });
  await expect.element(page.getByTestId('settings-models-desktop-only')).toHaveTextContent('Coding Plan、API Key 和自定义模型目前只能在电脑上设置。');
  expect(document.querySelectorAll('[data-testid="settings-models-desktop-only"]')).toHaveLength(1);
  expect(document.querySelector('[data-testid="settings-coding-plans"], [data-testid="settings-api-models"], [data-testid="settings-custom-models"], [data-testid="custom-model-dialog"], [data-testid="settings-model-machine"]')).toBeNull();
  // Voice input records on phones too, so the auxiliary group stays with that one row: naming and review run on a desktop host.
  const auxiliary = page.getByTestId('settings-auxiliary-models');
  await expect.element(auxiliary).toBeVisible();
  expect(document.querySelectorAll('[data-testid="settings-auxiliary-models"]')).toHaveLength(1);
  await expect.element(auxiliary.getByTestId('settings-voice-input-model')).toHaveTextContent('快速转写');
  expect(auxiliary.element().querySelectorAll('.gg-settings-row')).toHaveLength(1);
  expect(auxiliary.element().querySelector('[data-settings-anchor="review-model"], [data-testid="auto-review-model"], .gg-settings-note')).toBeNull();
  expect(page.getByRole('button', { name: '重试', exact: true }).query()).toBeNull();
  expect(document.body.textContent).not.toContain('host bridge');
  await act(async () => { await userEvent.click(page.getByTestId('settings-model-provided-manage')); });
  await expect.element(page.getByTestId('settings-model-usable')).toHaveTextContent('可用平台模型');
  await act(async () => { await userEvent.click(page.getByRole('switch')); });
  expect(state.hidden).toHaveBeenCalledExactlyOnceWith('available', true);
  expect(state.config).not.toHaveBeenCalled();
  expect(state.settings).not.toHaveBeenCalled();
  expect(state.agents).not.toHaveBeenCalled();
});

it.each(['android', 'ios'])('%s shows no auxiliary group when the service offers no voice model', async os => {
  state.os = os; state.voice = [];
  await renderWithAppProviders(harness, <ModelSection />, { auth: { id: `mobile-no-voice-${os}`, nickname: '测试账号', avatarUrl: '' }, contacts: {} });
  await expect.element(page.getByTestId('settings-models-desktop-only')).toBeVisible();
  await until('voice model list is read', () => state.voiceReads > 0);
  await expect.poll(() => page.getByTestId('settings-auxiliary-models').query()).toBeNull();
  expect(page.getByText('辅助任务模型').query()).toBeNull();
});

function setupDesktopModels() {
  state.os = 'desktop';
  expect(platform.capabilities.modelSettings).toBe(true);
  state.config.mockResolvedValue({ listCustomModels: async () => ({ success: true, data: [] }) });
  state.settings.mockImplementation(async (key: string) => {
    const value = key === 'autoReviewModel' ? null : { titleModel: 'gugu-fast' };
    return { value, defaults: value, overrides: {} };
  });
}

it('keeps groups flat and the add action available in the phone layout for hosts with model settings', async () => {
  setupDesktopModels();
  await renderWithAppProviders(harness, <Pane paneRole="detail" mobile className="gg-settings-detail">
    <div className="gg-settings-body"><ModelSection /></div>
  </Pane>, { auth: { id: 'desktop-models', nickname: '测试账号', avatarUrl: '' }, contacts: {} });
  await until('desktop model configuration is read', () => state.config.mock.calls.length > 0);
  await expect.element(page.getByTestId('settings-coding-plans')).toBeVisible();
  expect(page.getByTestId('settings-api-models').query()).toBeNull();
  const customModels = page.getByTestId('settings-custom-models');
  await expect.element(customModels).toBeVisible();
  const group = customModels.element();
  const style = getComputedStyle(group);
  expect(style.boxShadow).toBe('none');
  expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)');
  expect(style.borderRadius).toBe('0px');
  // The group label is the shared settings label: no rule of its own under it.
  expect(getComputedStyle(group.querySelector('.gg-section-label')!, '::after').borderTopWidth).toBe('0px');
  await expect.element(customModels.getByTestId('settings-model-provided-manage')).toBeVisible();
  expect(page.getByTestId('settings-models-desktop-only').query()).toBeNull();
  await act(async () => { await userEvent.click(page.getByTestId('custom-model-add')); });
  await expect.element(page.getByTestId('custom-model-dialog')).toBeVisible();
});

it.each(['zh-CN', 'en-US'] as const)('%s model errors use the shared localized error outlet', locale => {
  setLocalePreference(locale);
  const cause = new Error('[session] host bridge unavailable: the desktop app lacks the preload injection, the web app lacks the task page host connection');
  const wrappedCause = new Error("Error invoking remote method 'models': Error: [session] host bridge unavailable: missing preload\nprivate stack");
  const expected = locale === 'zh-CN'
    ? '暂时无法连接这台设备，请重新打开应用后再试。'
    : 'Cannot connect to this device right now. Reopen the app and try again.';
  expect(errorText(cause)).toBe(messageForUser(cause));
  expect(errorText(cause)).toBe(expected);
  expect(messageForUser(wrappedCause)).toBe(expected);
  expect(errorText({ message: cause.message })).not.toContain('preload');
});

it('returns focus to the model manager button after a keyboard dismissal', async () => {
  setupDesktopModels();
  await page.viewport(1280, 800);
  await renderWithAppProviders(harness, <ModelSection />, { auth: { id: 'desktop-focus', nickname: '测试账号', avatarUrl: '' }, contacts: {} });
  const manage = page.getByTestId('settings-model-provided-manage');
  await expect.element(manage).toBeVisible();
  const opener = manage.element() as HTMLButtonElement;
  opener.focus();
  expect(document.activeElement).toBe(opener);
  await act(async () => { await userEvent.keyboard('{Enter}'); });
  const dialog = page.getByTestId('settings-model-provided-dialog');
  await until('focus moved inside the provided models dialog', () => dialog.query()?.contains(document.activeElement) === true);
  await act(async () => { await userEvent.keyboard('{Escape}'); });
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(manage).toHaveFocus();
});

it('a community installation without platform models shows no models provided by Gugu', async () => {
  state.os = 'desktop';
  resetInstallationCapabilitiesForTest({ release: 'community', capabilities: new Set() });
  await renderWithAppProviders(harness, <ModelSection />, { auth: { id: 'community-models', nickname: '测试账号', avatarUrl: '' }, contacts: {} });
  await expect.element(page.getByTestId('settings-model-pane')).toBeInTheDocument();
  expect(document.querySelector('[data-testid="settings-model-provided-manage"]')).toBeNull();
  await act(async () => { resetInstallationCapabilitiesForTest({ release: 'official', capabilities: new Set(['platform_models']) }); });
  await expect.element(page.getByTestId('settings-model-provided-manage')).toBeVisible();
});

// A server without Gugu's own models has no row above the note: the note's pull up towards that row hid its first line.
it.each([['with', ['platform_models']], ['without', []]] as const)('%s platform models the phone note stays whole below the header', async (_, capabilities) => {
  resetInstallationCapabilitiesForTest({ release: capabilities.length ? 'official' : 'community', capabilities: new Set(capabilities) });
  await renderWithAppProviders(harness, <div data-settings-section="model"><Pane paneRole="detail" mobile className="gg-settings-detail">
    <div className="gg-settings-body"><ModelSection /></div>
  </Pane></div>, { auth: { id: `note-${capabilities.length}`, nickname: '测试账号', avatarUrl: '' }, contacts: {} });
  const note = page.getByTestId('settings-models-desktop-only');
  await expect.element(note).toBeVisible();
  const top = () => note.element().getBoundingClientRect().top;
  const body = () => document.querySelector('.gg-settings-body')!.getBoundingClientRect().top;
  if (capabilities.length) {
    const row = page.getByTestId('settings-model-provided-manage');
    await expect.element(row).toBeVisible();
    await expect.poll(() => Math.round(top() - row.element().getBoundingClientRect().bottom)).toBe(2);
  } else {
    await expect.poll(() => top() - body()).toBeGreaterThanOrEqual(0);
  }
});
