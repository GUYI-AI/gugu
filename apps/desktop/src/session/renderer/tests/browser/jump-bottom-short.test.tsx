/** @jsxImportSource solid-js */
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import type { TranscriptItem, TranscriptTurn } from '@session-chat/model';
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition';
import '@/styles/tokens.css';

const disposers: (() => void)[] = [];
afterEach(() => disposers.splice(0).forEach(dispose => dispose()));
const command = (id: string, seq: number): TranscriptItem => ({ kind: 'execute-tool-call', id, seq, toolCallId: id, command: id, title: id, status: 'done' });

it('a conversation that fits its view is at the bottom, also after a fold in it was opened', async () => {
  await page.viewport(720, 900);
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.className = 'gugu-skin emlight';
  host.style.cssText = 'position:fixed;inset:0;width:720px;height:900px';
  document.body.append(host);
  const reported: boolean[] = [];
  const view = createChatView({ context, state, parent: host, onAtBottomChange: atBottom => reported.push(atBottom) });
  disposers.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const turn: TranscriptTurn = { id: 'once', seq: 0, initiator: 'user', startedAt: 1000, endedAt: 9000, outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'input', seq: 0, role: 'user', text: 'Why does the sign-in fail?' },
    command('a', 1),
    { kind: 'message', id: 'narration', seq: 2, role: 'assistant', text: 'The request went out and the server accepted it, but nothing was kept on this computer. '.repeat(5) },
    command('b', 3),
    { kind: 'message', id: 'answer', seq: 99, role: 'assistant', text: 'It was saved to the old folder.' } ] };
  state.transcript.history.seed([turn]);
  state.viewState.setCollapsed('once:process', true);
  const fold = () => host.querySelector<HTMLElement>('[data-conversation-narration="narration"] [aria-expanded]');
  await until('the narration is drawn', () => !!fold());
  const height = () => host.querySelector('[data-chat-canvas]')?.getBoundingClientRect().height;
  const before = height();
  fold()!.click();
  await until('the narration opened', () => height() !== before);
  await untilStable('the fold settled', height);
  const scroller = host.querySelector('[class*=scrollContainer]')!;
  expect(scroller.scrollHeight, 'everything fits').toBeLessThanOrEqual(scroller.clientHeight);
  expect(reported.at(-1)).not.toBe(false);
});
