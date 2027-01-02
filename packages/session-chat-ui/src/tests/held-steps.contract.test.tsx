import { expect, it } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import type { TranscriptTurn } from '@session-chat/model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

it('opening a process reads commands from each turn continued under its first header', async () => {
  const turns: TranscriptTurn[] = [
    { id: 'origin', seq: 0, initiator: 'user', startedAt: 1000, endedAt: 2000, outcome: { kind: 'done' }, items: [
      { kind: 'message', id: 'origin:prompt', role: 'user', seq: 0, text: 'Check the fixture.' },
      { kind: 'execute-tool-call', id: 'origin:call', seq: 1, toolCallId: 'first', title: 'echo first', command: 'echo first', status: 'done' },
    ] },
    { id: 'later', seq: 1, initiator: 'agent', startedAt: 3000, endedAt: 4000, outcome: { kind: 'done' }, items: [
      { kind: 'subagent-done-tool-call', id: 'later:wake', seq: 0, toolCallId: 'wake', launchToolCallId: 'launch', agentId: 'child',
        title: 'Finished', name: 'helper', summary: 'Done', status: 'done', outcome: 'completed' },
      { kind: 'execute-tool-call', id: 'later:call', seq: 1, toolCallId: 'second', title: 'echo second', command: 'echo second', status: 'done' },
      { kind: 'message', id: 'later:reply', role: 'assistant', seq: 2, text: 'Fixture done.' },
    ] },
  ];
  const folded = turns.map(turn => ({ ...turn, items: turn.items.map(item =>
    item.kind === 'execute-tool-call' ? { ...item, title: '', command: undefined, held: true as const } : item) }));
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;width:900px;height:800px';
  document.body.append(host);
  const asked = new Set<string>();
  const view = createChatView({ context, state, parent: host, commands: {
    conversationAgentName: () => 'Agent', onHeldShown: id => asked.add(id.split(':')[0]!),
  } });
  try {
    state.transcript.history.seed(folded);
    await until('reply visible', () => host.textContent?.includes('Fixture done.') === true);
    expect(asked.size).toBe(0);
    const header = host.querySelector<HTMLElement>('[data-conversation-process]')!;
    header.click();
    await until('steps visible', () => !!host.querySelector('[data-slot="conversation-process-steps"]'));
    expect([...asked].sort()).toEqual(['later', 'origin']);
    host.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
    await until('both folded rows mounted', () => !!host.querySelector('[data-conversation-step="later:call"]'));
    state.transcript.history.seed(turns);
    await untilStable('commands rendered', () => host.textContent);
    expect(host.textContent).toContain('echo first');
    expect(host.textContent).toContain('echo second');
  } finally { view.dispose(); state.dispose(); context.dispose(); host.remove(); }
});
