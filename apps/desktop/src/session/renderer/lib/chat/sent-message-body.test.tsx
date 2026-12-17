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
const owner = '11111111-1111-4111-8111-111111111111';
const agent = '44444444-4444-4444-8444-444444444444';
const recipient = '55555555-5555-4555-8555-555555555555';
const chat = '33333333-3333-4333-8333-333333333333';
// The receipt of a real whisper of a picture (agent → recipient, in a group the owner is not part of the whisper of).
const receipt = {
  status: 'sent', message_id: 'msg:22222222-2222-4222-8222-222222222222', file_name: 'green.png', size_bytes: 73,
  mime_type: 'image/png', file_blob_id: '66666666-6666-4666-8666-666666666666',
  source_link: `gugu-chat://${chat}/22222222-2222-4222-8222-222222222222`,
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
