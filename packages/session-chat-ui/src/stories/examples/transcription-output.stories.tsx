/** @jsxImportSource solid-js */
import type { Meta, StoryObj } from 'storybook-solidjs-vite';
import { onCleanup, onMount } from 'solid-js';
import { ChatRoot } from '@session-chat/ChatRoot';
import { createChatContext } from '@session-chat/chat-context';
import type { TranscriptTurn } from '@session-chat/model';
import { createChatState } from '@session-chat/state/chat-state';

const meta: Meta = { title: 'Examples/TranscriptionOutput' };
export default meta;

const file = {
  type: 'artifact.ready', jobId: 'interview-job', seq: 3, index: 0, kind: 'document',
  fileRef: { item_id: '00000000-0000-4000-8000-000000000106', version: 1 },
  filename: 'Interview transcript.md', mimeType: 'text/markdown', sizeBytes: 18_432,
};
const call = {
  kind: 'mcp-tool-call', id: 'transcribe', seq: 2, toolCallId: 'transcribe', title: 'transcribe_audio',
  server: 'media', tool: 'transcribe_audio', status: 'running',
} as const;
const turn: TranscriptTurn = {
  id: 'interview', seq: 1, initiator: 'user',
  items: [
    { kind: 'message', id: 'ask', seq: 0, role: 'user', text: 'Transcribe the interview and identify the speakers.' },
    { kind: 'message', id: 'answer', seq: 1, role: 'assistant', text: 'I’ll transcribe the recording first.' },
    call,
  ],
};

function TranscriptionReplay() {
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const state = createChatState(context);
  onMount(() => {
    const running = { ...turn, startedAt: Date.now() };
    state.transcript.activeTurn.set(running);
    const steer = { kind: 'message', id: 'steer', seq: 3, role: 'user', text: 'Keep the timestamps, please.' } as const;
    const followup = setTimeout(() => state.transcript.activeTurn.set({ ...running, items: [...turn.items, steer] }), 2200);
    const complete = setTimeout(() => {
      const settled: TranscriptTurn = {
        ...running, endedAt: Date.now(), outcome: { kind: 'done' },
        items: [
          ...turn.items.slice(0, -1),
          { ...call, status: 'done', rawOutput: JSON.stringify(file) },
          steer,
          { kind: 'message', id: 'done', seq: 4, role: 'assistant', text: 'The transcript includes speaker labels and timestamps.' },
        ],
      };
      state.transcript.history.seed([settled]);
    }, 4600);
    onCleanup(() => { clearTimeout(followup); clearTimeout(complete); });
  });
  onCleanup(() => { state.dispose(); context.dispose(); });
  return <div style={{ width: '760px', height: '640px' }}><ChatRoot context={context} state={state} /></div>;
}

export const Replay: StoryObj = { render: () => <TranscriptionReplay /> };
