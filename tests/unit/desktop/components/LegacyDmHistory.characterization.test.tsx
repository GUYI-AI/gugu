// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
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

beforeEach(() => {
  vi.resetAllMocks();
  services.owner.mockReturnValue(scope.ownerUserId);
  services.list.mockReturnValue(reading([{ rows: [chat], scope }]));
  services.messages.mockReturnValue(reading([{ rows: [message(2, 'Latest')], beforeSeq: null }]));
});

afterEach(cleanup);

describe('legacy private chat history', () => {
  it('opens the only session chat then returns to the list and can reopen it', () => {
    const onClose = vi.fn();
    render(<LegacyDmHistoryDialog sessionId="session" onClose={onClose} />);
    expect(services.list).toHaveBeenLastCalledWith('session', '');
    expect(services.messages).toHaveBeenLastCalledWith('agent', 'chat');
    expect(screen.getByText('Latest')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'common.back' }));
    expect(screen.queryByText('Latest')).toBeNull();
    expect(screen.getByText('legacyDm.chatNumber 42')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'sessionHistory.open' }));
    expect(screen.getByText('Latest')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('lists duplicated chats once and keeps pagination available', () => {
    const renamed = { ...chat, name: 'Later name' };
    services.list.mockReturnValue(reading([{ rows: [chat], scope }, { rows: [renamed], scope }], services.loadList));
    render(<LegacyDmHistoryDialog sessionId="session" onClose={vi.fn()} />);
    expect(screen.getAllByRole('button', { name: 'sessionHistory.open' })).toHaveLength(1);
    expect(screen.getByText('Later name')).toBeTruthy();
    expect(services.messages).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'legacyDm.more' }));
    expect(services.loadList).toHaveBeenCalledTimes(1);
  });

  it('keeps the latest copy of a message and renders the transcript read-only', () => {
    services.messages.mockReturnValue(reading([
      { rows: [message(2, 'Kept', { is_mine: true }), message(3, 'Retracted body', { retracted_at: updatedAt })], beforeSeq: 2 },
      { rows: [message(1, 'Earlier'), message(2, 'Old copy')], beforeSeq: 1 },
    ], services.loadOlder));
    render(<LegacyDmHistoryDialog sessionId="session" onClose={vi.fn()} />);
    const transcript = within(screen.getByTestId('legacy-dm-messages'));
    const earlier = transcript.getByText('Earlier');
    const kept = transcript.getByText('Kept');
    expect(earlier.compareDocumentPosition(kept) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(earlier.getAttribute('data-sender')).toBe('legacyDm.unknownSender');
    expect(kept.getAttribute('data-sender')).toBe('Owner');
    expect(kept.getAttribute('data-read-only')).toBe('true');
    expect(transcript.queryByText('Old copy')).toBeNull();
    expect(transcript.queryByText('Retracted body')).toBeNull();
    fireEvent.click(transcript.getByRole('button', { name: 'legacyDm.older' }));
    expect(services.loadOlder).toHaveBeenCalledTimes(1);
  });
});
