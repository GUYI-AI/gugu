import { expect, it, vi } from 'vitest';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import { createChatContext } from '@session-chat/chat-context';
import { CodexReplyUpdates } from '@gugu/core/local/codex-memory-display';
import { decodeSessionUpdate } from '../../../session-core/src/acp/transport/decode';
import { foldMessageContent } from '../../../session-core/src/acp/reducer/message-fold';
import type { TranscriptMessage } from '@session-chat/model';
import { zhCNMessages } from '../../../../apps/desktop/src/session/renderer/localization/messages';
import { page } from 'vitest/browser';

const answer = '先把想保留的内容存到个人图库，之后就能在其他设备上使用。';
const trailer = '<oai-mem-citation>\n<citation_entries>\nexample:1-2|note=[synthetic example]\n</citation_entries>\n</oai-mem-citation>';
const translate = (key: string, values?: Readonly<Record<string, string | number>>) =>
  (zhCNMessages[key as keyof typeof zhCNMessages] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ''));

it('renders only a reference count; private source content never reaches the DOM or copy button', async () => {
  const stream = new CodexReplyUpdates();
  let reply: TranscriptMessage = { kind: 'message', id: 'reply', role: 'assistant', seq: 1, text: '' };
  for (const update of [stream.delta('reply', answer + '\n\n' + trailer), stream.complete('reply', '')]) {
    if (!update) continue;
    const event = decodeSessionUpdate(update);
    if (event.kind === 'message') reply = foldMessageContent(reply, event);
  }
  await page.viewport(760, 475);
  const ctx = createChatContext({ locale: () => 'zh-CN', translator: translate });
  ctx.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const state = createChatState(ctx);
  state.transcript.history.seed([{ id: 'turn', seq: 0, initiator: 'user', outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'question', seq: 0, role: 'user', text: '如何跨设备使用个人图库？' }, reply,
  ] }]);
  const host = document.createElement('div');
  host.className = 'emlight';
  host.style.cssText = 'position:fixed;inset:0;width:760px;height:475px;background:var(--chat-bg);';
  document.body.append(host);
  const copy = vi.fn(async (_text: string) => {});
  const view = createChatView({ context: ctx, state, parent: host, commands: { conversationAgentName: () => 'Codex', writeClipboardText: copy } });
  try {
    await expect.poll(() => host.innerText).toContain(answer);
    const trigger = host.querySelector<HTMLButtonElement>('[data-slot="memory-reference"] button')!;
    expect(trigger.textContent).toContain('参考了 1 条记忆');
    expect(host.outerHTML).not.toMatch(/oai-mem-citation|synthetic example|example:1-2/);
    if (import.meta.env.VITE_CITATION_SCREENSHOTS) await page.screenshot({ element: host, path: '__screenshots__/memory-count.png' });
    trigger.click();
    await expect.poll(() => trigger.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector(':popover-open')?.textContent).toContain('这些引用没有可显示的来源');
    if (import.meta.env.VITE_CITATION_SCREENSHOTS) await page.screenshot({ element: host, path: '__screenshots__/memory-expanded.png' });
    trigger.click();
    const row = trigger.closest('[data-agent-conversation-message]')!;
    row.querySelector<HTMLButtonElement>('[data-slot="message-copy"]')!.click();
    expect(copy).toHaveBeenCalledWith(answer + '\n\n');
  } finally { view.dispose(); host.remove(); }
});
