import { echoNames, inputEcho } from '@gugu/core/local/agent/deliveryIdentity';
import type { TranscriptItem, TranscriptTurn } from '../acp/models/turns/turn';
import { messageReferenceId } from '../acp/models/turns/message-reference';
import { identityKeys, ranFrom } from './runtime-turn';
import { clientMessageIdOf } from './inserts';
import type { StoredTurn } from './contract';

type Message = Extract<TranscriptItem, { kind: 'message' }>;

/** How much of an agent's message an outline keeps: a reader of it shows how the message began. */
const OUTLINE_TEXT_CHARS = 1280;

/**
 * @@@turn-facts - what a stored turn is looked up by, worked out once, as it is written (`TimelineTurnStore.append`):
 * the turn is then found and listed without reading any other, and none is read to learn that it is not the one.
 */
export type TurnFacts = {
  readonly id: string;
  readonly from: number | null;
  readonly names: readonly string[];
  /** Each message of a person's in it, by the names an input is found by (`echoNames`); `native`: as `StoredEcho`. */
  readonly echoes: readonly { readonly id: string; readonly native: boolean | null; readonly ids: readonly string[]; readonly sources: readonly string[] }[];
  readonly outline: TranscriptTurn;
};

export function turnFacts({ turn, native }: StoredTurn): TurnFacts {
  const shown = userMessages(turn).map((item) => ({ ...inputEcho({ id: item.id, text: item.text, clientMessageId: clientMessageIdOf(item) }), native: native ? false : null }));
  const echoes = [...(native ?? []).map((echo) => ({ ...echo, native: true })), ...shown];
  return {
    id: turn.id,
    from: ranFrom(turn) ?? null,
    names: turnNames(turn),
    echoes: echoes.map((echo) => ({ id: echo.id, native: echo.native, ...echoNames(echo) })),
    outline: outlineTurn(turn),
  };
}

/** The person's messages a turn shows. */
export function userMessages(turn: Pick<TranscriptTurn, 'items'>): Message[] {
  return turn.items.filter((item): item is Message => item.kind === 'message' && item.role === 'user');
}

/** The name a turn goes by for the point a revert steps back to (`revertAnchor`). */
export const anchorName = (anchor: string) => `anchor:${anchor}`;

/**
 * Everything a turn is asked for by: its id, its items' (nested ones too) and what they are referred to by elsewhere,
 * what its agent numbered in it (`identityKeys`), and the revert points on its person's messages.
 */
export function turnNames(turn: TranscriptTurn): string[] {
  const names = new Set<string>([turn.id, ...identityKeys(turn)]);
  const visit = (items: readonly TranscriptItem[]): void => {
    for (const item of items) {
      names.add(item.id);
      const reference = messageReferenceId(turn, item.id);
      if (reference) names.add(reference);
      const children = (item as { children?: readonly TranscriptItem[] }).children;
      if (children) visit(children);
    }
  };
  visit(turn.items);
  for (const { revertAnchor } of userMessages(turn)) if (revertAnchor) names.add(anchorName(revertAnchor));
  return [...names];
}

/**
 * A turn as a reader of what was said reads it (`SessionTimeline.pages({ outline: true })`): the person's messages
 * whole, the start of each of the agent's, and nothing else of the turn's items.
 */
export function outlineTurn(turn: TranscriptTurn): TranscriptTurn {
  const { items, terminals: _terminals, ...meta } = turn;
  return { ...meta, items: items.flatMap((item): TranscriptItem[] => {
    if (item.kind !== 'message') return [];
    const { content: _content, ...rest } = item;
    return [item.role === 'user' ? rest : { ...rest, text: item.text.slice(0, OUTLINE_TEXT_CHARS) }];
  }) };
}
