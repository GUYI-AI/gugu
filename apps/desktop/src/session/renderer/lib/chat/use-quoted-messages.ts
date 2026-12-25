import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ChatState, QuotedMessage } from '@gugu/session-chat-ui';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import { readIdentityDirectoryBridge, type IdentityDirectorySnapshot } from '@/lib/identityDirectoryBridge';
import { messageById } from '@/lib/messages/messageById';
import { useReplicas, valueOf } from '@/lib/replica';
import { hiddenSenders } from '@/lib/hiddenSenders';
import { i18n } from '@/i18n/runtime';

const noSubscribe = () => () => {};

/**
 * The quoted messages a transcript's painted quote lines name but do not hold (a session's reply to a message it did
 * not receive): each is read as the reader reads it (messageById, RLS) while a line shows it, and its sender and words
 * go to the conversation's state (`setQuotedMessage`), which draws the line. The returned call marks one id shown and
 * gives back the cleanup for when its line is no longer painted.
 */
export function useQuotedMessages(state: () => ChatState): (messageId: string) => () => void {
  const shown = useRef(new Map<string, number>());
  const [ids, setIds] = useState<readonly string[]>([]);
  const onShown = useCallback((messageId: string) => {
    const count = (step: number) => {
      const n = (shown.current.get(messageId) ?? 0) + step;
      if (n > 0) shown.current.set(messageId, n); else shown.current.delete(messageId);
      setIds([...shown.current.keys()]);
    };
    count(1);
    return () => count(-1);
  }, []);
  const readings = useReplicas(messageById, ids.map((id): [string] => [id]));
  const directory = readIdentityDirectoryBridge();
  const identities = useSyncExternalStore(directory?.subscribe ?? noSubscribe, () => directory?.getSnapshot() ?? null, () => null);
  useEffect(() => {
    ids.forEach((id, index) => {
      const reading = readings[index]!;
      if (reading.state === 'unknown') return;
      const row = valueOf(reading) ?? null;
      // Nothing read (no access, or the read failed): the line stays neutral; ❌ never "gone".
      const message = row ? quotedMessage(row, identities, sender => directory?.ensure([sender])) : null;
      if (message !== undefined) state().session.setQuotedMessage(id, message);
    });
  }, [ids, readings, identities, directory, state]);
  return onShown;
}

/** `undefined` while the sender's name is not in the directory yet: the line stays neutral rather than show an address. */
function quotedMessage(row: MessageItem, identities: IdentityDirectorySnapshot | null, ensure: (id: string) => void): QuotedMessage | undefined {
  const hidden = !!row.sender_user_id && hiddenSenders().has(row.sender_user_id);
  const base = { content: hidden ? i18n.t('safety.hidden', { ns: 'messaging' }) : row.content ?? '', gone: !hidden && !!row.retracted_at };
  if (!row.sender_user_id) return { ...base, from: row.via_webhook_name ?? null, fromId: null };
  const identity = identities?.[row.sender_user_id];
  if (!identity) {
    ensure(row.sender_user_id);
    return undefined;
  }
  return { ...base, from: identity.display_name, fromId: `user:${row.sender_user_id}` };
}
