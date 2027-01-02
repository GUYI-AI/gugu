import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { page } from 'vitest/browser';
import { SessionConversation } from '@/components/session-watch/SessionConversation';
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store';
import { RENDERER_MESSAGE_MENU_OPEN, type RendererMessageMenu } from '@/lib/contentContextMenu';
import { platform } from '@/platform';
import { getLocaleSnapshot, setLocalePreference } from '@/i18n';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { notify } from '@/lib/notices';
import { createReactHarness, renderWithAppProviders, deferred } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';

vi.mock('@gugu/core/cloud/config', async original => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({ chatView: 'double' }) } });
vi.mock('@/lib/notices', async original => ({ ...(await original<object>()), notify: vi.fn(() => 0) }));
vi.mock('@/components/session-watch/sessionpage-rpc', async original => ({
  ...(await original<object>()), fetchSessionOptions: vi.fn(() => new Promise(() => {})),
}));

// #940's four assertions follow the phone's current host after AgentThread was retired.
// The Markdown AST excludes the closing fence's delimiter newline from code.value.
const CODE = 'const message = "中文剪贴板";\nconsole.log(message);';
const TEXT = `\`\`\`javascript\n${CODE}\n\`\`\``;
let harness: ReturnType<typeof createReactHarness>;
const previousLocale = getLocaleSnapshot().preference;
afterEach(() => { harness?.cleanup(); vi.restoreAllMocks(); vi.mocked(notify).mockClear(); setLocalePreference(previousLocale); });

async function mountCopy() {
  await page.viewport(390, 844);
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  const timeline = emptyAgentWatchTimeline();
  timeline.turns = [{ id: 'turn:s1', seq: 1, initiator: 'user', outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'prompt', seq: 0, role: 'user', text: 'reply with code' },
    { kind: 'message', id: 'code', seq: 1, role: 'assistant', text: TEXT },
  ] }];
  await renderWithAppProviders(harness, <SessionConversation timeline={timeline} deviceId="device" sessionId="copy-task" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} });
  const reply = () => harness.container.querySelector<HTMLElement>('[data-conversation-text="code"]');
  await until('conversation reply mounts', () => !!reply());
  expect(harness.container.querySelector('[data-user-message-actions]')).toBeNull();
  return () => {
    const capture = vi.fn();
    window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, capture, { once: true });
    reply()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(capture).toHaveBeenCalledTimes(1);
    const menu = capture.mock.calls[0][0].detail as RendererMessageMenu;
    menu.onCopy!();
  };
}

const copied = () => vi.mocked(notify).mock.calls.some(([notice]) => notice.tier === 'success' && notice.title === translateSessionMessage('transcript.copied'));

it.each(['en-US', 'zh-CN'] as const)('copies the complete multiline Chinese reply through the host while the WebView refuses writes (%s)', async (locale) => {
  await act(async () => { setLocalePreference(locale); });
  const browser = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('WebView clipboard denied'));
  const write = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue();
  const copy = await mountCopy();
  copy();
  await until('reply copied feedback follows host success', copied);
  expect(write).toHaveBeenCalledExactlyOnceWith(TEXT);
  expect(browser).not.toHaveBeenCalled();
});

it.each(['en-US', 'zh-CN'] as const)('offers a separate code-block action that copies raw code (%s)', async (locale) => {
  await act(async () => { setLocalePreference(locale); });
  const browser = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('WebView clipboard denied'));
  const write = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue();
  await mountCopy();
  await until('code copy action mounts', () => !!harness.container.querySelector(`button[aria-label="${translateSessionMessage('transcript.copyCode')}"]`));
  harness.container.querySelector<HTMLButtonElement>(`button[aria-label="${translateSessionMessage('transcript.copyCode')}"]`)!.click();
  await until('raw code is copied', () => write.mock.calls.length > 0);
  expect(write).toHaveBeenCalledExactlyOnceWith(CODE);
  expect(browser).not.toHaveBeenCalled();
});

it.each(['en-US', 'zh-CN'] as const)('waits for the native write before showing copied feedback (%s)', async (locale) => {
  await act(async () => { setLocalePreference(locale); });
  const browser = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('WebView clipboard denied'));
  const pending = deferred<void>();
  const write = vi.spyOn(platform, 'writeClipboardText').mockReturnValue(pending.promise);
  const copy = await mountCopy();
  copy();
  expect(write).toHaveBeenCalledExactlyOnceWith(TEXT);
  expect(copied()).toBe(false);
  await act(async () => pending.resolve());
  await until('copy success is shown', copied);
  expect(browser).not.toHaveBeenCalled();
});

it.each(['en-US', 'zh-CN'] as const)('reports a native refusal without copied feedback or browser fallback (%s)', async (locale) => {
  await act(async () => { setLocalePreference(locale); });
  const browser = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('WebView clipboard denied'));
  const error = new Error('Native clipboard refused');
  const write = vi.spyOn(platform, 'writeClipboardText').mockRejectedValue(error);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const copy = await mountCopy();
  copy();
  await until('copy failure reaches the host error outlet', () => vi.mocked(notify).mock.calls.some(([notice]) => notice.tier === 'error'));
  expect(write).toHaveBeenCalledExactlyOnceWith(TEXT);
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ tier: 'error', description: expect.stringContaining(error.message) }));
  expect(copied()).toBe(false);
  expect(browser).not.toHaveBeenCalled();
});
