/** Render-verify, harness entry layer: one turn laid out as the elements both sides (record, live) are compared on. */
import type { TranscriptTurn } from '@session-chat/model';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';

/** One element of a turn. */
export type Shape = { kind: 'person' | 'delivery' | 'words' | 'thinking' | 'tool'; id: string; size?: number; attachments?: number; native?: boolean };

export function shapeOf(turn: TranscriptTurn): Shape[] {
  return turn.items.flatMap((item): Shape[] => {
    const one = item as { kind: string; id: string; role?: string; text?: string; attachments?: unknown[]; _meta?: Record<string, unknown>; toolCallId?: string };
    if (one.kind === 'message' && one.role === 'user') {
      const delivery = readDeliveryEnvelope(one.text ?? '');
      return [{ kind: delivery ? 'delivery' : 'person', id: delivery?.segments.map((s) => s.facts?.messageId).join(',') || one.id,
        attachments: one.attachments?.length ?? 0, native: typeof one._meta?.guguClientMessageId === 'string' }];
    }
    if (one.kind === 'message') return [{ kind: 'words', id: one.id, size: one.text?.length ?? 0 }];
    if (one.kind === 'thinking') return [{ kind: 'thinking', id: one.id }];
    if (one.toolCallId) return [{ kind: 'tool', id: one.toolCallId }];
    return [];
  });
}

/** The facts the exhaustive world takes as variants, per turn. */
export function factsOf(items: readonly Shape[]) {
  const words = items.map((s, i) => (s.kind === 'words' ? i : -1)).filter((i) => i >= 0);
  const lastWords = words.at(-1) ?? -1;
  const inserts = items.map((s, i) => (i > 0 && (s.kind === 'delivery' || s.kind === 'person') ? i : -1)).filter((i) => i >= 0);
  return { inserts: inserts.length, insertsAfterLastWords: inserts.filter((i) => i > lastWords).length,
    attachments: items.reduce((n, s) => n + (s.attachments ?? 0), 0), userLinesWithClientId: items.filter((s) => s.native).length };
}
