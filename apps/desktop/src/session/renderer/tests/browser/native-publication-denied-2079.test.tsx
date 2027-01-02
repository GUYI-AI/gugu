import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createChatContext, createChatState, type ChatState, type ChatContext, type TranscriptTurn } from '@gugu/session-chat-ui';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { ChatTranscript } from '@renderer/lib/chat/chat-transcript';
import { FailedSendStatus } from '@/components/chat/FailedSendStatus';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { registerSessionLocaleResources, translateSessionMessage } from '@renderer/localization/locale-store';
import { ThemeProvider } from '@gugu/session-ui/react/primitives';
import { i18n, setLocalePreference } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@/styles/tokens.css';
import '@renderer/index.css';

let harness: ReturnType<typeof createReactHarness> | undefined;
let state: ChatState | undefined;
let context: ChatContext | undefined;
afterEach(() => { harness?.cleanup(); state?.dispose(); context?.dispose(); harness = undefined; });

it.each(['light', 'dark'] as const)('%s: real transcript shows independent input/reply refusals, explains them, and clears on ACK', async theme => {
  await page.viewport(1440, 900);
  setLocalePreference('zh-CN'); await i18n.changeLanguage('zh-CN'); registerSessionLocaleResources();
  document.documentElement.dataset.theme = theme;
  harness = createReactHarness();
  harness.container.className = `gugu-skin em${theme}`;
  harness.container.style.cssText = 'position:fixed;inset:0;padding:24px;display:flex;box-sizing:border-box;background:var(--bg);color:var(--fg)';
  context = createChatContext({ locale: () => 'zh-CN', translator: translateSessionMessage,
    layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  state = createChatState(context, { uri: 'publication-denied-fixture' });
  const turns: TranscriptTurn[] = [{ id: 'fixture-turn', seq: 1, initiator: 'user', startedAt: 1796256000000, endedAt: 1796256001000,
    items: [
      { kind: 'message', id: 'input', seq: 0, role: 'user', text: '请检查这条消息的同步状态。', _meta: { guguPublicationId: 'publication-input' } },
      { kind: 'message', id: 'reply', seq: 1, role: 'assistant', text: '已完成检查，结果保留在当前会话中。', _meta: { guguPublicationId: 'publication-reply' } },
    ] }];
  state.transcript.history.seed(turns);
  state.session.setNativePublicationFailures(['publication-input', 'publication-reply']);
  const retry = vi.fn(), discard = vi.fn();
  await renderWithAppProviders(harness, <ThemeProvider theme={theme}><SessionLocalizationProvider>
    <ChatTranscript context={context} state={state} style={{ flex: 1 }} commands={{ onRetrySend: retry, onDiscardSend: discard }} />
  </SessionLocalizationProvider></ThemeProvider>, { auth: null });
  await until('both publication failures are visible', () => harness!.container.querySelectorAll('[data-testid="message-send-failed"]').length === 2);
  for (const badge of harness!.container.querySelectorAll('[data-testid="message-send-failed"]')) {
    expect(badge.textContent).toBe('同步失败');
    expect(badge.getAttribute('aria-label')).toBe('同步失败');
  }
  await page.screenshot({ path: `native-publication-denied-${theme}.png` });
  await act(async () => { await page.getByTestId('message-send-failed').first().click(); });
  await expect.element(page.getByTestId('message-send-failed-menu')).toHaveTextContent('这条消息未同步出去，重启咕咕后会自动再试一次。');
  await expect.element(page.getByRole('menu', { name: '发送失败消息操作' })).toBeVisible();
  expect(document.body.textContent).not.toContain('native_conversation_publication_denied');
  expect(page.getByTestId('message-send-retry').query()).toBeNull();
  expect(page.getByTestId('message-send-discard').query()).toBeNull();
  await until('the disclosure animation has settled', () => {
    const menu = document.querySelector('[data-testid="message-send-failed-menu"]')!;
    return getComputedStyle(menu).opacity === '1' && menu.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished');
  });
  await page.screenshot({ path: `native-publication-denied-reason-${theme}.png` });
  await act(async () => { await page.getByTestId('message-send-failed').first().click(); });
  await act(async () => { state!.session.setNativePublicationFailures(['publication-reply']); });
  await until('only the unacknowledged reply remains failed', () => harness!.container.querySelectorAll('[data-testid="message-send-failed"]').length === 1);
  await act(async () => { state!.session.setNativePublicationFailures([]); });
  await until('ACK clears the view-only failure', () => harness!.container.querySelectorAll('[data-testid="message-send-failed"]').length === 0);
  expect(retry).not.toHaveBeenCalled(); expect(discard).not.toHaveBeenCalled();
  expect(turns[0]!.items[0]).not.toHaveProperty('publicationFailed');
});

it('keeps a refused input failed when the agent finishes and its record takes over', async () => {
  await page.viewport(1000, 560);
  setLocalePreference('zh-CN'); await i18n.changeLanguage('zh-CN'); registerSessionLocaleResources();
  document.documentElement.dataset.theme = 'light';
  harness = createReactHarness();
  harness.container.className = 'gugu-skin emlight';
  harness.container.style.cssText = 'position:fixed;inset:0;padding:32px;display:flex;box-sizing:border-box;background:var(--bg);color:var(--fg)';
  context = createChatContext({ locale: () => 'zh-CN', translator: translateSessionMessage,
    layout: { preset: 'double', userGutter: 0, agentConversation: true } });
  state = createChatState(context, { uri: 'publication-record-handover' });
  const input = { kind: 'message' as const, role: 'user' as const, id: 'client-input', seq: 0, text: '请检查这条消息的同步状态。',
    _meta: { guguClientMessageId: 'client-input', guguNativeMessageId: 'codex-input-1' } };
  const running: TranscriptTurn = { id: 'runtime-turn', seq: 1, initiator: 'user', startedAt: 1796256000000, items: [input] };
  state.transcript.activeTurn.set(running);
  state.session.setNativePublicationFailures(['publication-input', 'client-input']);
  await renderWithAppProviders(harness, <ThemeProvider theme="light"><SessionLocalizationProvider>
    <ChatTranscript context={context} state={state} style={{ flex: 1 }} />
  </SessionLocalizationProvider></ThemeProvider>, { auth: null });
  const failures = () => harness!.container.querySelectorAll('[data-testid="message-send-failed"]').length;
  await until('the refused live input is failed', () => failures() === 1);

  const recordedInput = { ...input, _meta: { guguNativeMessageId: 'codex-input-1' } };
  const reply = { kind: 'message' as const, role: 'assistant' as const, id: 'runtime-turn:message:codex-reply-1', seq: 1, text: '本机检查已完成。' };
  const finished: TranscriptTurn = { ...running, endedAt: 1796256002000, outcome: { kind: 'done' }, items: [recordedInput, reply] };
  await act(async () => { state!.transcript.history.seed([finished]); });
  await until('the agent’s completed answer is visible', () => harness!.container.textContent!.includes('本机检查已完成。'));
  if (import.meta.env.VITE_PUBLICATION_CAPTURE === '1') {
    await page.screenshot({ element: harness.container, path: 'publication-after-agent-completed.png' });
  }
  expect(failures(), 'completing the turn did not acknowledge its input').toBe(1);

  // A fresh reader gets the record's own row ID. Its provider message alias still identifies exactly this refusal.
  await act(async () => {
    state!.session.setNativePublicationFailures(['publication-input', 'client-input', 'native-publication:user:codex-input-1']);
    state!.transcript.history.seed([{ ...finished, items: [{ ...recordedInput, id: 'record-input' }, reply] }]);
  });
  await until('the reopened record still shows one refusal', () => failures() === 1);
  await act(async () => { state!.session.setNativePublicationFailures([]); });
  await until('the input’s publication ACK clears the failure', () => failures() === 0);
});

it('keeps retry/discard for existing callers and maps the new reason into English too', async () => {
  setLocalePreference('en-US'); await i18n.changeLanguage('en-US'); registerSessionLocaleResources();
  const retry = vi.fn(), discard = vi.fn();
  harness = createReactHarness();
  await renderWithAppProviders(harness, <SessionLocalizationProvider><FailedSendStatus reason="Network unavailable" onRetry={retry} onDiscard={discard} /></SessionLocalizationProvider>, { auth: null });
  await act(async () => { await page.getByTestId('message-send-failed').click(); });
  await expect.element(page.getByRole('menu', { name: 'Failed message actions' })).toBeVisible();
  await act(async () => { await page.getByTestId('message-send-retry').click(); });
  expect(retry).toHaveBeenCalledTimes(1);
  await act(async () => { await page.getByTestId('message-send-failed').click(); });
  await act(async () => { await page.getByTestId('message-send-discard').click(); });
  expect(discard).toHaveBeenCalledTimes(1);
  const { messageForUser } = await import('@/lib/userFacingError');
  for (const error of ['native_conversation_publication_denied', 'Native personal-message publication failed: native_conversation_publication_denied',
    Object.assign(Error('publication failed'), { code: '42501', reason: 'native_conversation_publication_denied' })]) {
    expect(messageForUser(error)).toBe('This message was not synced. Gugu will automatically try once more when you restart it.');
  }
});
