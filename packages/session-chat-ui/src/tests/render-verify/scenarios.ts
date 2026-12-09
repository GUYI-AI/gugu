/**
 * Hand-cut scenarios: the host's event order as it was observed in the product when a defect was reported. They say
 * only what the host did and when; what counts as wrong is left to the generic rules (rules.ts).
 */
import type { TranscriptItem, TranscriptTurn } from '@session-chat/model';
import type { Scenario } from './driver';

const FIRST = '帮我看一下这个项目的目录结构。';
/** `itemId`: the record's own id for the message (a native record names it its own way; the client id rides in _meta). */
const userTurn = (id: string, messageId: string, text: string, extra: Partial<TranscriptTurn> = {}, itemId = messageId): TranscriptTurn => ({
  id, seq: 0, initiator: 'user', startedAt: Date.parse('2026-12-05T03:00:00Z'),
  items: [{ kind: 'message', role: 'user', id: itemId, seq: 0, text, _meta: { guguClientMessageId: messageId } } as TranscriptItem],
  ...extra,
});
const bash = (id: string, seq: number): TranscriptItem => ({ kind: 'execute-tool-call', id, seq,
  toolCallId: id, title: `ls ${id}`, command: `ls ${id}`, status: 'done' } as TranscriptItem);

/** A new agent's first message: the host hands it over, re-reads an empty timeline before the record is written, then the turn lands. (#4658, gd#2261, checklist 11) */
const firstMessageEmptyReread: Scenario = {
  id: 'first-message-empty-reread',
  sources: ['#4658', 'gd#2261', 'msg:ca2d5d45'],
  steps: [
    { note: 'host shows the first message as pending (held)', promise: [{ id: 's1:creation:0', text: FIRST }],
      apply: ({ state }) => state.session.setPendingPrompt({ id: 's1:creation:0', text: FIRST, sentAt: Date.now(), held: true }), frames: 6 },
    { note: 'host releases it and re-seeds an empty history (record not written yet)',
      apply: ({ state }) => {
        state.session.setPendingPrompt({ id: 's1:creation:0', text: FIRST, sentAt: Date.now(), held: false });
        state.transcript.history.seed([]);
      }, frames: 20 },
    { note: 'the record lands: the first turn carries the message', promise: [{ id: 's1:creation:0', text: FIRST }],
      apply: ({ state }) => state.transcript.history.seed([userTurn('s1:turn:0', 's1:creation:0', FIRST)]), frames: 10 },
  ],
};

/** A new session's first input reaches history before its live turn attaches. (#3877, #3654) */
const firstMessageHistoryBeforeLive: Scenario = {
  id: 'first-message-history-before-live',
  sources: ['#3877', '#3654'],
  steps: [
    { note: 'host shows the first message as pending (held)', promise: [{ id: 's2:creation:0', text: FIRST }],
      apply: ({ state }) => state.session.setPendingPrompt({ id: 's2:creation:0', text: FIRST, sentAt: Date.now(), held: true }), frames: 6 },
    // Held for several frames: in #3877 the page drew this window long enough for a person to see it twice.
    { note: 'a history read carries the running turn', promise: [{ id: 's2:creation:0', text: FIRST }],
      apply: ({ state }) => state.transcript.history.seed([userTurn('s2:turn:0', 's2:creation:0', FIRST, {}, 'native-s2-0')]), frames: 6 },
    { note: 'the live snapshot attaches the same turn',
      apply: ({ state }) => {
        state.transcript.history.seed([]);
        state.transcript.activeTurn.set(userTurn('s2:turn:0', 's2:creation:0', FIRST, {}, 'native-s2-0'));
      }, frames: 12 },
  ],
};

/** A reader collapses a running turn's process; the turn then finishes. (#3788, gd#1429) */
const liveProcessCollapsedThenDone = (): Scenario => {
  const live: TranscriptTurn = { ...userTurn('t3', 't3-input', '跑一下测试。'), items: [
    { kind: 'message', id: 't3-input', seq: 0, role: 'user', text: '跑一下测试。' } as TranscriptItem, bash('t3-cmd', 1)] };
  const done: TranscriptTurn = { ...live, endedAt: Date.parse('2026-12-05T03:00:10Z'), outcome: { kind: 'done' },
    items: [...live.items, { kind: 'message', id: 't3-reply', seq: 2, role: 'assistant', text: '测试跑完了。' } as TranscriptItem] };
  return {
    id: 'live-process-collapsed-then-done',
    sources: ['#3788', 'gd#1429', 'gd#1754'],
    steps: [
      { note: 'turn running with a command', promise: [{ id: 't3-input', text: '跑一下测试。' }], processes: { 't3:process': 'live' },
        apply: ({ state }) => state.transcript.activeTurn.set(live), settle: true },
      { note: 'reader collapses the running process', toggle: 't3:process', apply: () => undefined, settle: true },
      { note: 'turn finishes', processes: { 't3:process': 'done' },
        apply: ({ state }) => { state.transcript.history.append([done]); state.transcript.activeTurn.set(null); }, settle: true },
    ],
  };
};

export const handScenarios: Scenario[] = [firstMessageEmptyReread, firstMessageHistoryBeforeLive, liveProcessCollapsedThenDone()];
