import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { createChatContext, createChatState, type TranscriptTurn } from '@gugu/session-chat-ui';
import type { IdentityDirectoryBridge, IdentityDirectorySnapshot } from '@/lib/identityDirectoryBridge';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { createReactHarness, displayIdentity } from '../../../../../../../tests/support/testHarness';
import type { TimelineOutlineTurn, TimelineTurn } from '../../features/sessions/view/session-timeline-turns';
import { useTranscriptTimeline } from '../../features/sessions/view/use-transcript-timeline';

const viewer = () => null;
const select = (turns: TimelineTurn[]) => turns;

function turn(id: string, seq: number, reply: string, prompt = `Prompt ${id}`): TranscriptTurn {
  return {
    id, seq, initiator: 'user', startedAt: seq,
    items: [
      { kind: 'message', id: `${id}-input`, seq: 0, role: 'user', text: prompt },
      { kind: 'message', id: `${id}-reply`, seq: 1, role: 'assistant', text: reply },
    ],
  };
}

function outlineOf(id: string): TimelineOutlineTurn {
  return {
    id,
    inputs: [{
      itemId: `${id}-input`, reference: `reference-${id}`, first: true, segments: null,
      candidates: [{ text: `Prompt ${id}`, sender: null }], reply: `Outline ${id}`,
    }],
  };
}

it('keeps outline, committed, and streaming previews in order as an older turn loads', async () => {
  const context = createChatContext({ locale: () => 'en-US' });
  const chat = createChatState(context);
  const harness = createReactHarness();
  const committed = turn('committed', 2, 'Committed reply');
  const active = turn('active', 3, 'First words');
  chat.transcript.history.seed([committed]);
  chat.transcript.activeTurn.set(active);
  const outline = [outlineOf('older'), outlineOf('committed')];

  function Probe() {
    const turns = useTranscriptTimeline(chat.transcript, viewer, select, chat.session, outline);
    return <ul>{turns.map(row => <li key={row.id} data-turn={row.id} data-reference={row.reference}>{row.reply}</li>)}</ul>;
  }

  const rows = () => [...harness.container.querySelectorAll<HTMLLIElement>('li')].map(node =>
    [node.dataset.turn, node.textContent, node.dataset.reference]);
  try {
    await harness.render(<Probe />);
    expect(rows()).toEqual([
      ['older', 'Outline older', 'reference-older'],
      ['committed', 'Committed reply', undefined],
      ['active', 'First words', undefined],
    ]);

    await act(async () => chat.transcript.activeTurn.set(turn('active', 3, 'First words followed by more')));
    expect(rows().at(-1)).toEqual(['active', 'First words followed by more', undefined]);

    await act(async () => chat.transcript.history.prepend([turn('older', 1, 'Loaded older reply')]));
    expect(rows()).toEqual([
      ['older', 'Loaded older reply', undefined],
      ['committed', 'Committed reply', undefined],
      ['active', 'First words followed by more', undefined],
    ]);
  } finally {
    harness.cleanup();
    chat.dispose();
    context.dispose();
  }
});

it('adds a historical delivery when its missing sender identity arrives', async () => {
  const context = createChatContext({ locale: () => 'en-US' });
  const chat = createChatState(context);
  const harness = createReactHarness();
  const listeners = new Set<() => void>();
  let directory: IdentityDirectorySnapshot = {};
  const ensure = vi.fn();
  vi.stubGlobal('__GUGU_IDENTITY_DIRECTORY__', {
    getSnapshot: () => directory,
    getProfiles: () => null,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    ensure,
  } satisfies IdentityDirectoryBridge);
  chat.transcript.history.seed([turn('historical', 1, 'Historical reply', renderDeliveryEnvelope({
    route: 'chat', fromId: 'user:late-author', from: 'Ada', messageId: 'msg:historical',
    at: '2026-11-03', chat: '7', chatKind: 'group', content: 'Historical question',
  }))]);

  function Probe() {
    const turns = useTranscriptTimeline(chat.transcript, viewer, select);
    return <>{turns.map((item) => <p key={item.id}>{item.prompt}</p>)}</>;
  }

  try {
    await harness.render(<Probe />);
    expect(harness.container.textContent).toBe('');
    expect(ensure).toHaveBeenCalledWith(['late-author']);
    directory = { 'late-author': displayIdentity('late-author', { display_name: 'Ada' }) };
    for (const listener of listeners) listener();
    await until('the historical question is visible after identity resolves', () =>
      harness.container.textContent === 'Historical question');
  } finally {
    harness.cleanup();
    vi.unstubAllGlobals();
    chat.dispose();
    context.dispose();
  }
});
