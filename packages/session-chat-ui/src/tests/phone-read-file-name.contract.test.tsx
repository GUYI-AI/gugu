/** @jsxImportSource solid-js */
import { afterEach, expect, it, vi } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatState } from '@session-chat/state/chat-state';
import { createChatView } from '@session-chat/chat-view';
import { until } from '../../../../tests/support/awaitCondition';

const teardown: (() => void)[] = [];
afterEach(() => teardown.splice(0).forEach(dispose => dispose()));

it("shows the name of the file a phone agent opened, once the host has read it, and never its link", async () => {
  const link = 'gugu-file://0b6f0c1e-7a52-4c1b-9d0e-2f3a4b5c6d7e';
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 0, agentConversation: true });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:0;left:0;width:390px;height:700px';
  document.body.append(host);
  const release = vi.fn();
  const onFileLinksShown = vi.fn(() => release);
  const view = createChatView({ context, state, parent: host, commands: { conversationAgentName: () => 'Fixture agent', onFileLinksShown } });
  teardown.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  state.transcript.activeTurn.set({ id: 'live', seq: 0, initiator: 'user', startedAt: Date.now() - 4000, items: [
    { kind: 'message', id: 'input', seq: 0, role: 'user', text: 'Which product fell?' },
    { kind: 'mcp-tool-call', id: 'read', seq: 1, toolCallId: 'read', title: 'phone_file_read', server: 'gugu', tool: 'phone_file_read', status: 'done',
      rawInput: JSON.stringify({ file_path: link, offset: 8192 }) },
  ] });
  await until('the steps are drawn', () => !!host.querySelector('[data-collapse-id="live:run:read"]'));
  expect(onFileLinksShown).not.toHaveBeenCalled();
  host.querySelector<HTMLElement>('[data-collapse-id="live:run:read"]')!.click();
  await until('the step is drawn', () => !!host.querySelector('[data-slot="tool-call"]'));
  expect(onFileLinksShown).toHaveBeenCalledExactlyOnceWith([link]);
  expect(host.querySelector('[data-slot="tool-call-query"]')).toBeNull();
  state.session.setFileReading(link, { name: 'sales.csv', reason: null });
  await until('the name is drawn', () => host.querySelector('[data-slot="tool-call-query"]')?.textContent?.trim() === 'sales.csv');
  expect(await view.find('sales.csv')).toEqual({ currentIndex: 1, total: 1 });
  view.dispose();
  expect(release).toHaveBeenCalledOnce();
});
