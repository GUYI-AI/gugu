// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels';
import { sentChatMessagesOf } from '@gugu/session-core/session-record/sent-message';
import { resolveAttachment } from '@/lib/files/attachmentBytes';
import { SentMessageBody } from './sent-message-body';
import { openSentFile } from './sent-message-open';

// @@@whisper-read-as - A file an agent whispered to someone else is not its owner's to read: the message reached only the
// agent and its recipient. Its task timeline draws that send for the owner, so the card reads the file as the agent,
// whose message it is. Read as the owner, the server answers `gone` and the card says the file was deleted.
const owner = 'cc6e6aec-a4f2-4bbc-8530-ee7cb16a2065';
const agent = '08d0ab8b-e87a-44f8-8933-28b44fc08ea9';
const recipient = '81bfa969-dea1-4ad5-a2b4-fdfe190ea401';
const chat = 'b0c62fd4-11d5-4a77-acef-89b06e394179';
// The receipt of a real whisper of a picture (agent → recipient, in a group the owner is not part of the whisper of).
const receipt = {
  status: 'sent', message_id: 'msg:2848b854-06fc-43fc-a61c-b15ca35a14b3', file_name: 'green.png', size_bytes: 73,
  mime_type: 'image/png', file_blob_id: '0dc96472-1836-4624-b8e1-31ed26dc2e30',
  source_link: `gugu-chat://${chat}/2848b854-06fc-43fc-a61c-b15ca35a14b3`,
};

const mocks = vi.hoisted(() => ({ shown: [] as MessageItem[], opened: [] as unknown[] }));
vi.mock('@/lib/messages/followConversationLink', () => ({ openMessageFile: (file: unknown) => { mocks.opened.push(file); } }));
vi.mock('@/components/chat/MessageBody', () => ({ MessageBody: ({ message }: { message: MessageItem }) => { mocks.shown.push(message); return null; } }));
vi.mock('@/lib/files/fileAccess', async (original) => ({
  ...await original<typeof import('@/lib/files/fileAccess')>(),
  mainKeepsFiles: true,
  fileReader: (as?: string | null) => ({ accountId: owner, actorId: as ?? owner }),
  // The server's answer for this message, as it was read on the test backend: the agent and the recipient read it, the owner does not.
  resolveFile: async (_ref: unknown, actor: { actorId: string }) => actor.actorId === agent || actor.actorId === recipient
    ? { status: 'ready', revision: { source: 'managed-object', file_name: 'green.png', content_type: 'image/png', size_bytes: 73, sha256: 'a'.repeat(64) }, dispose: async () => undefined }
    : { status: 'gone', sha256: null },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

it('reads a whispered file in its task timeline as the agent that sent it', async () => {
  const [message] = sentChatMessagesOf({
    kind: 'mcp-tool-call', id: 'call', seq: 1, toolCallId: 'call', title: 'message_send', tool: 'message_send', server: 'gugu', status: 'done',
    rawInput: JSON.stringify({ chat_id: chat, file_path: 'green.png', to_user_ids: [`user:${recipient}`], whisper: true }),
    outputText: JSON.stringify(receipt),
  });
  expect(message).toBeDefined();
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<SentMessageBody message={message!} onSize={() => undefined}
    commands={{ conversationAgentUserId: () => agent, conversationAgentSession: () => null }} />));
  const shown = mocks.shown.at(-1)!;
  const source = parseAttachmentContent(shown.content, shown)!.source;
  const file = await resolveAttachment(source);
  expect(file.status).toBe('ready');
  // Opened from the card, it is read the same way: ❌ by its link, which reads the message again as the owner.
  const onOpenLink = vi.fn();
  openSentFile(parseAttachmentContent(shown.content, shown)!, shown, { onOpenLink });
  expect(onOpenLink).not.toHaveBeenCalled();
  expect(mocks.opened).toMatchObject([{ fileName: 'green.png', source: { kind: 'message', as: agent } }]);
  act(() => root.unmount());
});
