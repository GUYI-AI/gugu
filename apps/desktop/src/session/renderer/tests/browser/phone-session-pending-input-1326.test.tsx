import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { page, userEvent } from 'vitest/browser';
import { SessionConversation } from '@/components/session-watch/SessionConversation';
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store';
import { state, changed, EMPTY } from '@/lib/outbox/kinds/sessionInput';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';
import '@renderer/index.css';
import type { LifeView, NativeInputRetryOptions, NativeInputRetryResult } from '@shared/core/sessions/session-life';
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { i18n } from '@/i18n';
import { ModalRenderer } from '@renderer/lib/modal/modal-renderer';
import { modalStore } from '@renderer/lib/modal/modal-store';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';

const { retry, resend, discard, start } = vi.hoisted(() => ({ retry: vi.fn(async () => {}), start: vi.fn(async () => {}),
  resend: vi.fn(async (_sessionId: string, _messageId: string, _options?: NativeInputRetryOptions): Promise<NativeInputRetryResult> => ({ kind: 'done' })),
  discard: vi.fn(async () => {}) }));
const hostLife = vi.hoisted(() => ({ view: null as LifeView | null }));
const hostHistory = vi.hoisted(() => ({ read: vi.fn() }));
// The version the session's host says when its link opens (`machineAppVersion`): null = not known yet, as an old host.
const hostVersion = vi.hoisted(() => ({ current: null as string | null }));
vi.mock('@/components/session-watch/useSessionLifeView', () => ({ useSessionLifeView: () => ({ view: hostLife.view, error: null, current: () => hostLife.view }) }));
vi.mock('@/lib/outbox/kinds/sessionInput', async original => ({ ...(await original<object>()), retrySessionInputs: retry }));
vi.mock('@gugu/core/cloud/config', async original => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({ chatView: 'double' }) } });
vi.mock('@/components/session-watch/sessionpage-rpc', async original => ({ ...(await original<object>()), fetchSessionOptions: vi.fn(() => new Promise(() => {})), fetchOlder: hostHistory.read, machineAppVersion: () => hostVersion.current, machineRpc: () => ({ sessions: { lifeRetryUnknown: resend, lifeDiscard: discard, lifeStart: start } }) }));

// A timeline that has had its first snapshot: until then an unknown receipt is not placed.
const loaded = () => ({ ...emptyAgentWatchTimeline(), cursor: { epoch: 'e', seq: 0 } });
let harness: ReturnType<typeof createReactHarness>;
afterEach(async () => {
  hostVersion.current = null;
  modalStore.closeModal();
  harness?.cleanup();
  Object.assign(state(), { accountId: null, rows: EMPTY, valid: () => false });
  retry.mockClear();
  resend.mockReset();
  resend.mockResolvedValue({ kind: 'done' });
  discard.mockClear();
  start.mockClear();
  hostLife.view = null;
  hostHistory.read.mockReset();
  await i18n.changeLanguage('en-US');
});

it('clears an unknown incoming marker when the phone already has its native bubble', async () => {
  await page.viewport(390, 844);
  const text = renderDeliveryEnvelope({ route: 'session-direct', from: 'Remote sender', fromType: 'agent', fromId: 'session:sender', messageId: 'msg:incoming', at: 'now', content: 'Incoming phone instruction' });
  hostLife.view = { sessionId: 'phone-task', version: 1, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, nativeSession: null,
    pending: { count: 1, items: [{ seq: 1, messageId: 'incoming', kind: 'session-direct', text, preview: text, state: 'unknown', failure: null }] } };
  const timeline = loaded();
  timeline.turns = [{ id: 'native', seq: 0, initiator: 'agent', items: [{ kind: 'message', id: 'native-echo', seq: 0, role: 'user', text }], outcome: { kind: 'done' } }];
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, <SessionConversation timeline={timeline} deviceId="device" sessionId="phone-task" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} });
  await until('confirmed agent delivery is folded without its unknown receipt', () => !!harness.container.querySelector('[data-agent-activity][data-expanded="false"]') && !harness.container.querySelector('[data-send-state="unknown"]'));
  await userEvent.click(harness.container.querySelector('[data-agent-activity] button[data-collapse-id]')!);
  await until('the matched native bubble renders without an unresolved marker', () => !!harness.container.querySelector('[data-user-card="native-echo"]') && !harness.container.querySelector('[data-send-state="unknown"]'));
  expect(harness.container.querySelectorAll('[data-user-card]')).toHaveLength(1);
  expect(harness.container.querySelector('[data-user-card="native-echo"]')).not.toBeNull();
  expect(harness.container.textContent).toContain('Remote sender');
  expect(harness.container.querySelector('[data-send-state="unknown"]')).toBeNull();
  expect(resend).not.toHaveBeenCalled();
});

it.each([false, true])('only resends an unmatched phone input on an explicit click when its host supports recovery (%s)', async supported => {
  await page.viewport(390, 844);
  const text = renderDeliveryEnvelope({ route: 'session-direct', from: 'Remote sender', fromType: 'agent', fromId: 'session:sender', messageId: 'msg:not-landed', at: 'now', content: 'Unconfirmed phone instruction' });
  hostLife.view = { sessionId: 'phone-task', version: 1, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, nativeSession: null,
    pending: { count: 1, items: [{ seq: 1, messageId: 'not-landed', kind: 'session-direct', text, preview: text, state: 'unknown', failure: null,
      ...(supported ? { resendable: true } : {}) }] } };
  const send = vi.fn();
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, <SessionConversation timeline={loaded()} deviceId="device" sessionId="phone-task" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={send} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} });
  await until('the unmatched incoming input is visible with its unknown receipt', () => !!harness.container.querySelector('[data-user-card="not-landed"]') && !!harness.container.querySelector('[data-send-state="unknown"]'));
  expect(resend).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  const action = harness.container.querySelector('[data-send-state="unknown"] button');
  if (supported) {
    expect(action?.textContent).toMatch(/Resend|重发/);
    await userEvent.click(action!);
    // The explicit click negotiates consent; a successful host still completes in one call.
    expect(resend).toHaveBeenCalledExactlyOnceWith('phone-task', 'not-landed', { allowConfirmation: true });
  } else {
    expect(action).toBeNull();
    expect(resend).not.toHaveBeenCalled();
  }
  expect(harness.container.querySelectorAll('[data-user-card]')).toHaveLength(1);
  expect(retry).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('uses the ordinary pending projection on the phone, keeping acceptance and automatic recovery in the same bubble', async () => {
  await page.viewport(390, 844);
  // A host that draws the messages it holds (#5917): the sender's copy holds its place, receiving, until the host names it.
  // An older host's answer is the last word: no copy waits after it (#5917 Known limits).
  hostVersion.current = '0.3.27';
  const input = { id: 'phone-send', sessionId: 'phone-task', accountId: 'owner', deviceId: 'device', text: 'hello from phone', createdAt: Date.now(), queued: false };
  Object.assign(state(), { accountId: 'owner', rows: [input], valid: () => true });
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, <SessionConversation timeline={loaded()} deviceId="device" sessionId="phone-task" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} });
  await until('phone pending input appears in the transcript', () => !!harness.container.querySelector('[data-user-card="phone-send"]') && !!harness.container.querySelector('[data-send-state="sending"]'));
  const bounds = harness.container.querySelector('[data-user-card]')!.getBoundingClientRect();
  expect(bounds.width).toBeGreaterThan(100);
  expect(bounds.height).toBeGreaterThan(10);
  await act(async () => { state().rows = []; changed(); });
  await until('host acknowledgement: three dots, waiting to be received', () => !!harness.container.querySelector('svg[data-send-state="receiving"]'));
  expect(harness.container.querySelectorAll('[data-user-card]')).toHaveLength(1);
  const received = harness.container.querySelector('[data-user-card]')!.getBoundingClientRect();
  expect([received.top, received.height]).toEqual([bounds.top, bounds.height]);
  const status = harness.container.querySelector('[data-send-state="receiving"]')!;
  expect(status.querySelectorAll('circle.gg-receive-dot')).toHaveLength(3);
  expect(getComputedStyle(status).position).toBe('absolute');
  await page.screenshot({ path: '__screenshots__/1344-phone-receiving.png' });
  await act(async () => { state().rows = [{ ...input, failure: { code: 'host-offline' } }]; changed(); });
  await until('offline input waits for automatic delivery', () => !!harness.container.querySelector('[data-send-state="waiting"]'));
  expect(harness.container.querySelector('svg[data-send-state="waiting"]')).not.toBeNull();
  expect(harness.container.querySelector('[data-send-state="failed"]')).toBeNull();
  for (const failure of [{ code: 'host-not-ready' }, { code: 'send-failed', message: 'connection refused' }] as const) {
    await act(async () => { state().rows = [{ ...input, failure }]; changed(); });
    await until('the sender retains automatic custody', () => !!harness.container.querySelector('[data-send-state="waiting"]'));
    expect(harness.container.querySelector('[data-send-state="waiting"] button')).toBeNull();
    expect(harness.container.querySelector('[data-send-state="failed"]')).toBeNull();
  }
  expect(harness.container.querySelector('svg[data-send-state="waiting"] title')?.textContent).toContain('Send interrupted');
  expect(retry).not.toHaveBeenCalled();
  expect(harness.container.querySelectorAll('[data-user-card]')).toHaveLength(1);
});


// On a host that does not draw its held messages (version not known: `hostVersion` null), an unknown receipt sent before
// the first turn held, while older pages are unread, is not drawn at the tail (`hostRowPrompts`, `hasOlder`): it would jump
// up when its page arrives. Once that page is on the timeline, the message is drawn there, once, with no unresolved
// marker and no second row at the tail.
it('never draws an unknown receipt at the tail while its older page is unread, and draws it once where that page puts it', async () => {
  await page.viewport(390, 844);
  const text = renderDeliveryEnvelope({ route: 'session-direct', from: 'Remote sender', fromType: 'agent', fromId: 'session:sender', messageId: 'msg:older-incoming', at: 'now', content: 'Older incoming instruction' });
  hostLife.view = { sessionId: 'phone-task', version: 1, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, nativeSession: null,
    pending: { count: 1, items: [{ seq: 1, messageId: 'older-incoming', kind: 'session-direct', text, preview: text, sentAt: 1000, state: 'unknown', failure: null }] } };
  const latest = { id: 'latest', seq: 2, initiator: 'user' as const, startedAt: 2000, items: [{ kind: 'message' as const, id: 'latest-user', seq: 0, role: 'user' as const, text: 'Latest human input' }], outcome: { kind: 'done' as const } };
  const timeline: ReturnType<typeof loaded> = { ...loaded(), hasOlder: true, turns: [latest] };
  const view = (shown: ReturnType<typeof loaded>) => <SessionConversation deviceId="device" sessionId="phone-task" agentName="Agent" nativeRecord sessionRuntime="acp"
    respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false} onStop={vi.fn()} stopping={false}
    onLoadOlder={vi.fn()} timeline={shown} />;
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, view(timeline), { contacts: {} });
  await until('the latest input is drawn', () => !!harness.container.querySelector('[data-user-card="latest-user"]'));
  expect(harness.container.textContent).not.toContain('Older incoming instruction');
  expect(harness.container.querySelector('[data-send-state="unknown"]')).toBeNull();
  const older = { id: 'older', seq: 1, initiator: 'agent' as const, items: [{ kind: 'message' as const, id: 'older-native', seq: 0, role: 'user' as const, text }], outcome: { kind: 'done' as const } };
  await renderWithAppProviders(harness, view({ ...timeline, hasOlder: false, turns: [older, latest] }), { contacts: {} });
  await until('the older confirmed agent delivery is folded without an unresolved marker', () => !!harness.container.querySelector('[data-agent-activity][data-expanded="false"]') && !harness.container.querySelector('[data-send-state="unknown"]'));
  await userEvent.click(harness.container.querySelector('[data-agent-activity] button[data-collapse-id]')!);
  await until('the older native bubble is drawn', () => !!harness.container.querySelector('[data-user-card="older-native"]'));
  expect(harness.container.querySelectorAll('[data-user-card]')).toHaveLength(2);
  expect(harness.container.querySelector('[data-user-card="older-incoming"]')).toBeNull();
  expect(harness.container.querySelector('[data-send-state="unknown"]')).toBeNull();
});

it('retains the phone recovery label on the same ordinary sending input', async () => {
  await page.viewport(390, 844);
  const input = { id: 'recovering-send', sessionId: 'phone-task', accountId: 'owner', deviceId: 'device', text: 'Recover and send', createdAt: Date.now(), queued: false };
  Object.assign(state(), { accountId: 'owner', rows: [input], valid: () => true });
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, <SessionConversation timeline={loaded()} deviceId="device" sessionId="phone-task" agentName="Agent" nativeRecord
    startupPrompt={{ id: input.id, text: input.text, starting: 'restoring', held: true }}
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} });
  await until('the sending bubble retains its restoration process', () => !!harness.container.querySelector('[data-send-state="sending"]') && /Restoring|恢复中/.test(harness.container.textContent ?? ''));
  expect(harness.container.querySelectorAll('[data-user-card]')).toHaveLength(1);
});


it('uses the shared failed-message disclosure on touch and the existing inline editor', async () => {
  await page.viewport(390, 844);
  const input = { id: 'phone-refused', sessionId: 'phone-task', accountId: 'owner', deviceId: 'device', text: 'keep this refused message',
    createdAt: Date.now(), queued: false, admission: 'rejected' as const, failure: { code: 'send-failed' as const, message: 'You no longer have permission to send to this task' } };
  Object.assign(state(), { accountId: 'owner', rows: [input], valid: () => true });
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, <SessionConversation timeline={loaded()} deviceId="device" sessionId="phone-task" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} });
  await until('the shared failure trigger is mounted', () => !!harness.container.querySelector('[data-testid="message-send-failed"]'));
  expect(harness.container.querySelectorAll('[data-user-card]')).toHaveLength(1);
  expect(harness.container.querySelector('[data-send-state="waiting"]')).toBeNull();
  await userEvent.click(harness.container.querySelector<HTMLElement>('[data-testid="message-send-failed"]')!);
  await until('touch disclosure shows the reason and existing actions', () => !!document.querySelector('[data-testid="message-send-failed-menu"]'));
  expect(document.querySelector('[data-testid="message-send-failed-menu"]')?.textContent).toContain(input.failure.message);
  expect(document.querySelector('[data-testid="message-send-retry"]')).not.toBeNull();
  expect(document.querySelector('[data-testid="message-send-discard"]')).not.toBeNull();
  await userEvent.click(harness.container.querySelector<HTMLElement>('[data-testid="message-send-failed"]')!);
  await until('the failure disclosure closes', () => !document.querySelector('[data-testid="message-send-failed-menu"]'));
  await act(async () => { (harness.container.querySelector('[data-slot="message-edit"]') as HTMLButtonElement).click(); });
  await until('the existing message editor opens for the refused row', () => !!harness.container.querySelector('[data-user-message-editor="phone-refused"]'));
  expect((harness.container.querySelector('textarea') as HTMLTextAreaElement).value).toBe(input.text);
  expect(retry).not.toHaveBeenCalled();
});

it('a first message its host refuses is drawn once, failed with its resend, ❌ not by the page as still going too', async () => {
  await page.viewport(390, 844);
  const text = 'Which products fall?\n\n[sales.csv](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)';
  Object.assign(state(), { accountId: 'owner', rows: [{ id: 'first', sessionId: 'phone-task', accountId: 'owner', deviceId: 'device', text,
    createdAt: Date.now(), queued: false, admission: 'rejected', failure: { code: 'send-failed', message: 'refused' } }], valid: () => true });
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, <SessionConversation timeline={loaded()} deviceId="device" sessionId="phone-task" agentName="Agent"
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false} phoneHost
    pendingFirstPrompt={{ id: 'first', text: 'Which products fall?', sentAt: Date.now() }}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} });
  await until('the refusal is shown', () => !!harness.container.querySelector('[data-testid="message-send-failed"]'));
  expect(harness.container.textContent).toContain('sales.csv');
  expect(harness.container.textContent!.split('Which products fall?')).toHaveLength(2);
});

it('offers resend and discard on a failed host row and discard on an unknown one, through the host commands', async () => {
  await page.viewport(390, 844);
  hostLife.view = { sessionId: 'phone-task', version: 1, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, nativeSession: null,
    pending: { count: 2, items: [
      { seq: 1, messageId: 'host-refused', kind: 'session-direct', text: 'typed and refused', preview: 'typed and refused', state: 'failed', failure: 'The ACP runtime declined the prompt', resendable: true, discardable: true },
      { seq: 2, messageId: 'host-unknown', kind: 'session-direct', text: 'typed, outcome unknown', preview: 'typed, outcome unknown', state: 'unknown', failure: null, discardable: true },
    ] } };
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, <SessionConversation timeline={loaded()} deviceId="device" sessionId="phone-task" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} });
  // The host rows retain durable order; both states now use the same failed-send copy.
  const trigger = (index: number) => harness.container.querySelectorAll<HTMLButtonElement>('[data-testid="message-send-failed"]')[index]!;
  await until('both settled rows mount the shared failed-send control', () => harness.container.querySelectorAll('[data-testid="message-send-failed"]').length === 2);
  await userEvent.click(trigger(0));
  await until('the failed row offers both actions', () => !!document.querySelector('[data-testid="message-send-failed-menu"]'));
  expect(document.querySelector('[data-testid="message-send-discard"]')).not.toBeNull();
  await userEvent.click(document.querySelector<HTMLElement>('[data-testid="message-send-retry"]')!);
  // Failed host rows use the same explicit recovery API, without changing their notice/discard actions.
  expect(resend).toHaveBeenCalledExactlyOnceWith('phone-task', 'host-refused', { allowConfirmation: true });
  await until('the menu closes', () => !document.querySelector('[data-testid="message-send-failed-menu"]'));
  const unknown = trigger(1);
  // A row that brings its own words is read out by them, not by the generic hint.
  expect(unknown.getAttribute('aria-label')).toBe(unknown.textContent);
  await userEvent.click(unknown);
  await until('the unknown row offers discard only', () => !!document.querySelector('[data-testid="message-send-failed-menu"]'));
  await expect.element(page.getByRole('menu', { name: i18n.t('message.sendStatus.failedActions', { ns: 'messaging' }) })).toBeInTheDocument();
  expect(document.querySelector('[data-testid="message-send-retry"]')).toBeNull();
  await userEvent.click(document.querySelector<HTMLElement>('[data-testid="message-send-discard"]')!);
  expect(discard).toHaveBeenCalledExactlyOnceWith('phone-task', 'host-unknown');
  expect(retry).not.toHaveBeenCalled();
});

it.each([
  ['en-US', false], ['en-US', true], ['zh-CN', false], ['zh-CN', true],
] as const)('phone recovery uses plain %s copy and submits consent only on confirmation (%s)', async (locale, confirmed) => {
  await page.viewport(390, 844);
  await i18n.changeLanguage(locale);
  hostLife.view = { sessionId: 'phone-task', version: 1, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, nativeSession: null,
    pending: { count: 1, items: [{ seq: 1, messageId: 'tail-input', kind: 'session-direct', text: 'old input', preview: 'old input',
      state: 'unknown', failure: null, resendable: true, discardable: true }] } };
  resend.mockResolvedValueOnce({ kind: 'confirmation-required', confirmation: 'phone-row-consent', reason: 'native_lookup_failed', detail: 'EACCES /fixture/private/raw-detail-marker' });
  const send = vi.fn();
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, <SessionLocalizationProvider>
    <SessionConversation timeline={loaded()} deviceId="device" sessionId="phone-task" agentName="Agent" nativeRecord
      sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={send} agentWorking={false}
      onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />
    <ModalRenderer />
  </SessionLocalizationProvider>, { contacts: {} });
  await until('the unresolved phone input is visible', () => !!harness.container.querySelector('[data-testid="message-send-failed"]'));
  expect(resend).not.toHaveBeenCalled();
  await act(async () => { await userEvent.click(harness.container.querySelector<HTMLElement>('[data-testid="message-send-failed"]')!); });
  await until('the existing phone failure menu is open', () => !!document.querySelector('[data-testid="message-send-retry"]'));
  await act(async () => { await userEvent.click(document.querySelector<HTMLElement>('[data-testid="message-send-retry"]')!); });
  await until('the existing native delivery confirmation is open', () => !!document.querySelector('[role="dialog"]'));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.textContent).toContain(locale === 'zh-CN' ? '智能体那边的对话记录' : "The agent's conversation record");
  expect(dialog.textContent).toContain(locale === 'zh-CN' ? '再次发送可能产生重复' : 'could create a duplicate');
  expect(dialog.textContent).not.toMatch(/原生记录|native history/i);
  expect(dialog.textContent).not.toContain('native_lookup_failed');
  expect(dialog.textContent).not.toContain('raw-detail-marker');
  expect(resend).toHaveBeenCalledExactlyOnceWith('phone-task', 'tail-input', { allowConfirmation: true });
  const label = locale === 'zh-CN' ? (confirmed ? /^仍然重发/ : /^取消$/) : (confirmed ? /^Send again anyway/ : /^Cancel$/);
  await act(async () => { await userEvent.click(page.getByRole('button', { name: label })); });
  await until('confirmation is settled', () => !modalStore.isOpen && resend.mock.calls.length === (confirmed ? 2 : 1));
  if (confirmed) expect(resend).toHaveBeenNthCalledWith(2, 'phone-task', 'tail-input', { allowConfirmation: true, confirmation: 'phone-row-consent' });
  expect(harness.container.querySelectorAll('[data-user-card]')).toHaveLength(1);
  expect(send).not.toHaveBeenCalled(); expect(retry).not.toHaveBeenCalled(); expect(discard).not.toHaveBeenCalled();
});

// A stop (spec agent-dm-rendering §二, #224): the stopped turn ends with one line, no 「继续」; what the stop held waits in the
// queue above the composer, as on the desktop.
it.each([true, false])('a stop: the held message waits in the queue, the stopped turn is one line with no action (held: %s)', async held => {
  await page.viewport(390, 844);
  hostLife.view = { sessionId: 'phone-task', version: 1, kind: 'ready', stage: null, hold: held ? 'user-stop' : null, failure: null, lastExit: null, nativeSession: null,
    pending: held ? { count: 1, items: [{ seq: 1, messageId: 'held', kind: 'session-direct', text: 'held words', preview: 'held words', state: 'queued', discardable: true, held: true, failure: null }] } : { count: 0, items: [] } };
  const send = vi.fn(async () => {});
  const timeline = loaded();
  timeline.turns = [{ id: 'stopped-turn', seq: 0, initiator: 'user', items: [{ kind: 'message', id: 'stopped-turn:user', seq: 0, role: 'user', text: 'earlier work' }],
    outcome: { kind: 'cancelled', reason: 'cancelled' } }] as never;
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, <SessionConversation timeline={timeline} deviceId="device" sessionId="phone-task" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={send} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} />, { contacts: {} });
  await until('the stopped line', () => !!harness.container.querySelector('[data-slot="turn-outcome-stopped"]'));
  expect(harness.container.querySelector('[data-slot="turn-outcome"] button'), 'a stopped turn offers no action').toBeNull();
  if (held) {
    await until('the held message waits in the queue', () => !!harness.container.querySelector('[data-queued-prompt-id="held"]'));
    expect([...harness.container.querySelectorAll('[data-user-card]')].some(card => card.textContent?.includes('held words')), 'not in the conversation').toBe(false);
  }
  expect(send).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it('tells the page when the person starts typing, which is what wakes a sleeping cloud computer', async () => {
  await page.viewport(390, 844);
  const edit = vi.fn();
  harness = createReactHarness();
  harness.container.style.cssText = 'height:700px;width:390px;display:flex;flex-direction:column';
  await renderWithAppProviders(harness, <SessionConversation timeline={loaded()} deviceId="device" sessionId="typing-task" agentName="Agent" nativeRecord
    sessionRuntime="acp" respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} onDraftEdit={edit} />, { contacts: {} });
  await until('the composer is there', () => !!harness.container.querySelector('[contenteditable="true"]'));
  expect(edit).not.toHaveBeenCalled();
  await userEvent.type(harness.container.querySelector<HTMLElement>('[contenteditable="true"]')!, 'h');
  await until('the edit is reported', () => edit.mock.calls.length > 0);
});
