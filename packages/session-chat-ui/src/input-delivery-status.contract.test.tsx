/** @jsxImportSource solid-js */
import { afterEach, expect, it, vi } from 'vitest';
import { page } from '@vitest/browser/context';
import { render } from 'solid-js/web';
import { InputSendStatus, INPUT_SEND_FAILURE_HEIGHT } from './components/rows/message/InputSendStatus';
import { CommandsContext } from './components/contexts/CommandsContext';
import { ChatTranslationProvider, defaultChatTranslator } from './localization';
import type { ChatCommands } from './commands';
import type { ChatMessage } from './model';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).reverse().forEach(close => close()));
function status(state: NonNullable<ChatMessage['sendStatus']>['state'], retryable: boolean, commands: ChatCommands, chinese = false, publicationFailed = false, retrying = false, extra: Partial<ChatMessage> = {}) {
  const host = document.createElement('div'); document.body.appendChild(host);
  const item: ChatMessage = { kind: 'message', id: 'input-one', seq: 0, role: 'user', text: 'test input', publicationFailed, sendStatus: { state, retryable, ...(retrying ? { retrying: true, reason: "Retrying…" } : {}) }, ...extra };
  const dispose = render(() => <ChatTranslationProvider value={{ locale: () => chinese ? 'zh-CN' : 'en-US', translate: key =>
    !chinese ? defaultChatTranslator(key) : key === 'transcript.retrySend' ? '重发' : key === 'transcript.sendFailed' ? '发送失败' : defaultChatTranslator(key) }}>
    <CommandsContext.Provider value={() => commands}><InputSendStatus item={item} top={0} right={0} /></CommandsContext.Provider>
  </ChatTranslationProvider>, host);
  cleanup.push(() => { dispose(); host.remove(); }); return host;
}

it.each([false, true])('unknown recovery only sends on an explicit click (Chinese=%s)', async chinese => {
  const resend = vi.fn(); const host = status('unknown', true, { onRetrySend: resend }, chinese);
  expect(resend).not.toHaveBeenCalled();
  expect(host.textContent).toBe(chinese ? '发送失败重发' : 'Failed to sendResend');
  await page.getByRole('button', { name: chinese ? '重发' : 'Resend', exact: true }).click();
  expect(resend).toHaveBeenCalledExactlyOnceWith('input-one');
});

it('asks for the input itself where the history shows it under an id of its own', async () => {
  const resend = vi.fn(), canDiscard = vi.fn(() => false);
  status('unknown', true, { onRetrySend: resend, canDiscardSend: canDiscard, onInputSendFailureMount: vi.fn() }, false, false, false,
    { id: 'copy-in-the-history', sendStatus: { state: 'unknown', retryable: true, input: 'input-one' } });
  await page.getByRole('button', { name: 'Resend', exact: true }).click();
  expect(resend).toHaveBeenCalledExactlyOnceWith('input-one');
  expect(canDiscard).toHaveBeenCalledWith('input-one');
});

it('preserves the failed-message row geometry and button style', () => {
  const unknown = status('unknown', true, { onRetrySend: vi.fn() });
  const failed = status('failed', true, { onRetrySend: vi.fn() });
  const a = unknown.querySelector<HTMLElement>('[role=alert]')!, b = failed.querySelector<HTMLElement>('[role=alert]')!;
  expect(a.style.cssText).toBe(b.style.cssText);
  expect(a.getBoundingClientRect().height).toBe(INPUT_SEND_FAILURE_HEIGHT);
  expect(unknown.querySelector('button')!.style.cssText).toBe(failed.querySelector('button')!.style.cssText);
  expect(failed.textContent).toContain('Resend');
});

it('does not expose an unsupported resend on an older host or with no command', () => {
  const old = status('unknown', false, { onRetrySend: vi.fn() });
  const detached = status('unknown', true, {});
  expect(old.querySelector('button')).toBeNull(); expect(detached.querySelector('button')).toBeNull();
  expect(old.textContent).toContain('Failed to send'); expect(detached.textContent).toContain('Failed to send');
});

it('labels an accepted input that failed to sync without offering a resend', () => {
  const host = status('failed', true, { onRetrySend: vi.fn() }, false, true);
  expect(host.textContent).toBe('Sync failed');
  expect(host.querySelector('button')).toBeNull();
});

it('mounts a reason-only disclosure for a publication failure without retrying or discarding engine input', () => {
  const mount = vi.fn();
  status('failed', true, { onRetrySend: vi.fn(), canDiscardSend: () => true, onInputSendFailureMount: mount }, false, true);
  expect(mount).toHaveBeenCalledWith(expect.objectContaining({
    error: 'native_conversation_publication_denied', retryable: false, discardable: false,
  }));
});

it.each(['sending', 'waiting'] as const)('%s (on its way to the host) is one ring beside the bubble: no status line, no action', state => {
  const host = status(state, false, { onRetrySend: vi.fn() });
  expect(host.querySelectorAll('svg')).toHaveLength(1);
  expect(host.querySelector('.gg-ring-march')).not.toBeNull();
  expect(host.querySelector('[role=alert], [role=status], button')).toBeNull();
  expect(host.querySelector('svg')!.getAttribute('data-send-state')).toBe(state);
});

it('receiving (the host has it, the agent has not taken it in) is three dots, not the ring: no status line, no action', () => {
  const host = status('receiving', false, { onRetrySend: vi.fn() });
  expect(host.querySelectorAll('svg')).toHaveLength(1);
  expect(host.querySelector('.gg-ring-march')).toBeNull();
  expect(host.querySelectorAll('.gg-receive-dot')).toHaveLength(3);
  expect(host.querySelector('[role=alert], [role=status], button')).toBeNull();
  expect(host.querySelector('svg')!.getAttribute('data-send-state')).toBe('receiving');
});

it('delivered draws nothing', () => {
  expect(status('accepted', false, { onRetrySend: vi.fn() }).childElementCount).toBe(0);
});

it('a recovery is visibly retrying, not failed with an active retry button', () => {
  const host = status('sending', false, { onRetrySend: vi.fn() }, false, false, true);
  const note = host.querySelector<HTMLElement>('[data-send-state="retrying"]');
  expect(note?.textContent).toBe('Retrying…');
  expect(note?.getBoundingClientRect().height).toBe(INPUT_SEND_FAILURE_HEIGHT);
  expect(host.querySelector('[role=alert], button')).toBeNull();
});

// @@@host-emits-inserts: a message its host could not deliver is drawn from the host's insert, not as a failed turn of
// the page's own; what that turn offered (reporting it, beside the resend) stays.
it('a message its host could not deliver offers its resend and a report of it; one without the host\'s word offers no report', async () => {
  const report = vi.fn();
  const delivered = { at: 5000, _meta: { guguDelivery: { state: 'failed', resendable: true, failure: 'offline' } } } as Partial<ChatMessage>;
  const failed: ChatMessage['sendStatus'] = { state: 'failed', retryable: true, error: '无法连接' };
  const host = status('failed', true, { onRetrySend: vi.fn(), onReportTurn: report }, false, false, false, { ...delivered, sendStatus: failed });
  expect(host.textContent).toBe('Failed to sendResendReport a problem');
  await page.getByRole('button', { name: 'Report a problem', exact: true }).click();
  expect(report).toHaveBeenCalledExactlyOnceWith({ turnId: 'pending:input-one:turn', startedAt: 5000, summary: 'Failed to send · 无法连接' });
  // The sender's own failure (no host holds it) is the outbox's to say: no report.
  const sender = status('failed', true, { onRetrySend: vi.fn(), onReportTurn: report });
  expect(sender.textContent).toBe('Failed to sendResend');
});
