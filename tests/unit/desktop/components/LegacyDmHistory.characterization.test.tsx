// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import { LegacyDmHistoryDialog } from '@/components/legacy-dm-history/LegacyDmHistory';
import type { LegacyDm } from '@/components/legacy-dm-history/data';

const services = vi.hoisted(() => ({
  owner: vi.fn(),
  list: vi.fn(),
  messages: vi.fn(),
  loadList: vi.fn(),
  loadOlder: vi.fn(),
}));

vi.mock('@/components/legacy-dm-history/legacyDmReplicas', () => ({
  legacyDmList: services.list,
  legacyDmMessages: services.messages,
}));
vi.mock('@/lib/replicaPages', () => ({
  useReplicaPages: (read: (...args: never[]) => unknown, args: never[]) => read(...args),
}));
vi.mock('@/components/legacy-dm-history/useLegacyDmOwner', () => ({
  useLegacyDmOwner: services.owner,
}));
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => false }));
vi.mock('@/lib/avatarIdentity', () => ({ useAvatarIdentity: () => ({ display_name: 'Owner' }) }));
vi.mock('@/session/renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({
    locale: 'en',
    translate: (key: string, values?: { number: number }) => values ? `${key} ${values.number}` : key,
  }),
}));
vi.mock('@/components/chat/PaneFilePreviewHost', () => ({
  PaneFilePreviewHost: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/components/chat/useMessageFilePreview', () => ({
  useMessageFilePreview: () => ({ beside: (content: ReactNode) => content, open: vi.fn() }),
}));
vi.mock('@/components/chat/MessageBody', () => ({
  MessageBody: ({ message, readOnly, senderName }: { message: MessageItem; readOnly: boolean; senderName: string }) =>
    <p data-read-only={readOnly} data-sender={senderName}>{message.content}</p>,
}));

const updatedAt = '2026-11-01T10:00:00Z';
const scope = { ownerUserId: 'owner', agentUserId: 'agent' };
const chat: LegacyDm = { id: 'chat', publicId: 42, name: null, updatedAt, agent: null };

function message(seq: number, content: string, fields?: Partial<MessageItem>): MessageItem {
  return {
    id: `message-${seq}`,
    chat_id: chat.id,
    sender_user_id: null,
    to_user_ids: null,
    seq,
    content,
    content_type: 'text',
    reply_to_message_id: null,
    retracted_at: null,
    created_at: updatedAt,
    is_mine: false,
    delivered: true,
    delivery_status: null,
    ...fields,
  };
}

function reading<Page>(pages: Page[], more: (() => void) | null = null) {
  return {
    pages,
    first: { state: 'value', value: pages[0] },
    more,
    loadingMore: false,
    moreFailed: null,
  };
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.resetAllMocks();
  services.owner.mockReturnValue(scope.ownerUserId);
  services.list.mockReturnValue(reading([{ rows: [chat], scope }]));
  services.messages.mockReturnValue(reading([{ rows: [message(2, 'Latest')], beforeSeq: null }]));
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
});

async function render(onClose = vi.fn()) {
  await act(async () => {
    root.render(<LegacyDmHistoryDialog sessionId="session" onClose={onClose} />);
  });
}

function buttons(name: string, parent: ParentNode = document) {
  return [...parent.querySelectorAll('button')].filter((button) =>
    (button.getAttribute('aria-label') ?? button.textContent?.trim()) === name
  );
}

async function click(name: string, parent: ParentNode = document) {
  const [button] = buttons(name, parent);
  if (!button) throw new Error(`Missing button: ${name}`);
  await act(async () => { button.click(); });
}

function paragraph(parent: ParentNode, text: string) {
  const found = [...parent.querySelectorAll('p')].find((element) => element.textContent === text);
  if (!found) throw new Error(`Missing message: ${text}`);
  return found;
}

describe('legacy private chat history', () => {
  it('opens the only session chat then returns to the list and can reopen it', async () => {
    const onClose = vi.fn();
    await render(onClose);
    expect(services.list).toHaveBeenLastCalledWith('session', '');
    expect(services.messages).toHaveBeenLastCalledWith('agent', 'chat');
    expect(paragraph(document, 'Latest')).toBeTruthy();

    await click('common.back');
    expect(document.body.textContent).not.toContain('Latest');
    expect(document.body.textContent).toContain('legacyDm.chatNumber 42');
    await click('sessionHistory.open');
    expect(paragraph(document, 'Latest')).toBeTruthy();
    await click('common.close');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('lists duplicated chats once and keeps pagination available', async () => {
    const renamed = { ...chat, name: 'Later name' };
    services.list.mockReturnValue(reading([{ rows: [chat], scope }, { rows: [renamed], scope }], services.loadList));
    await render();
    expect(buttons('sessionHistory.open')).toHaveLength(1);
    expect(document.body.textContent).toContain('Later name');
    expect(services.messages).not.toHaveBeenCalled();
    await click('legacyDm.more');
    expect(services.loadList).toHaveBeenCalledTimes(1);
  });

  it('keeps the latest copy of a message and renders the transcript read-only', async () => {
    services.messages.mockReturnValue(reading([
      { rows: [message(2, 'Kept', { is_mine: true }), message(3, 'Retracted body', { retracted_at: updatedAt })], beforeSeq: 2 },
      { rows: [message(1, 'Earlier'), message(2, 'Old copy')], beforeSeq: 1 },
    ], services.loadOlder));
    await render();
    const transcript = document.querySelector('[data-testid=legacy-dm-messages]');
    if (!transcript) throw new Error('Missing transcript');
    const earlier = paragraph(transcript, 'Earlier');
    const kept = paragraph(transcript, 'Kept');
    expect(earlier.compareDocumentPosition(kept) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(earlier.getAttribute('data-sender')).toBe('legacyDm.unknownSender');
    expect(kept.getAttribute('data-sender')).toBe('Owner');
    expect(kept.getAttribute('data-read-only')).toBe('true');
    expect(transcript.textContent).not.toContain('Old copy');
    expect(transcript.textContent).not.toContain('Retracted body');
    await click('legacyDm.older', transcript);
    expect(services.loadOlder).toHaveBeenCalledTimes(1);
  });
});
