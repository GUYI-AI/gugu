import { describe, expect, it, vi } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import type { TranscriptTurn } from '@session-chat/model';
import { createChatState } from '@session-chat/state/chat-state';
import { until } from '../../../../tests/support/awaitCondition';

const user = { kind: 'message', id: 'request', seq: 0, role: 'user', text: 'Transcribe this interview' } as const;
const call = {
  kind: 'mcp-tool-call', id: 'transcription', seq: 1, toolCallId: 'transcription',
  title: 'transcribe_audio', tool: 'transcribe_audio', server: 'media', status: 'running',
} as const;
const image = { kind: 'unknown-tool-call', id: 'illustration', seq: 2, toolCallId: 'illustration',
  title: 'image_gen.imagegen', name: 'image_gen.imagegen', toolKind: 'other', status: 'running' } as const;
const steer = { kind: 'message', id: 'steer', seq: 3, role: 'user', text: 'Add speaker labels' } as const;

describe('transcription in the output grid', () => {
  it('stays in its original segment while running and opens the published Markdown through the host', async () => {
    const context = createChatContext({ locale: () => 'en-US' });
    context.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
    const state = createChatState(context);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:0;left:0;width:680px;height:700px';
    document.body.appendChild(host);
    const onOpenLink = vi.fn(() => true);
    const view = createChatView({ context, state, parent: host, commands: { onOpenLink } });
    const render = (items: TranscriptTurn['items']) => state.transcript.activeTurn.set({
      id: 'turn', seq: 0, initiator: 'user', startedAt: 100, items,
    });
    const slot = () => host.querySelector<HTMLElement>('[data-output-id="transcription:transcription:0"]');
    const phase = () => slot()?.querySelector<HTMLElement>('[data-transcription-state]')?.dataset.transcriptionState;
    try {
      render([user, call, image, steer]);
      await until('pending transcription', phase, value => value === 'running');
      expect(slot()?.querySelector('[data-slot="output-pending"] [role="status"]')?.textContent).toContain('Transcribing…');
      expect(slot()?.querySelector('button')).toBeNull();
      const boundary = host.querySelector('[data-agent-conversation-message="steer"]');
      expect(boundary).not.toBeNull();
      expect(slot()!.compareDocumentPosition(boundary!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(Array.from(slot()!.closest('[data-slot="turn-outputs"]')!.querySelectorAll('[data-output-id]'))
        .map(card => card.getAttribute('data-output-id'))).toEqual(['transcription:transcription:0', 'illustration:image:0']);

      const itemId = '00000000-0000-4000-8000-000000000106';
      const rawOutput = JSON.stringify({
        type: 'artifact.ready', jobId: 'interview', seq: 3, index: 0, kind: 'document',
        fileRef: { item_id: itemId, version: 1 }, filename: 'Interview.md', mimeType: 'text/markdown', sizeBytes: 384,
      });
      render([user, { ...call, status: 'done', rawOutput }, image, steer]);
      await until('ready transcription', phase, value => value === 'ready');
      expect(host.querySelectorAll('[data-transcription-state]')).toHaveLength(1);
      expect(slot()?.querySelector('[data-slot="output-pending"]')).toBeNull();
      expect(slot()!.compareDocumentPosition(host.querySelector('[data-agent-conversation-message="steer"]')!)
        & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const button = slot()?.querySelector<HTMLButtonElement>('button');
      expect(button?.getAttribute('aria-label')).toBe('Open Interview.md');
      button?.click();
      expect(onOpenLink).toHaveBeenCalledExactlyOnceWith(`gugu-file://${itemId}`);
    } finally {
      view.dispose();
      host.remove();
    }
  });
});
