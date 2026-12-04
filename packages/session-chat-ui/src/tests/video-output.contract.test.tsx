import { AcpTranscriptParser, decodeV2SessionUpdate } from '@gugu/session-core/acp';
import { describe, expect, it, vi } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import type { TranscriptTurn } from '@session-chat/model';
import { createChatState } from '@session-chat/state/chat-state';
import { videoOutput } from '@session-chat/state/video-output';
import { until } from '../../../../tests/support/awaitCondition';
import clip from '../../../../apps/desktop/src/assets/product-tour/feature-1.webm?url';

const call = {
  kind: 'mcp-tool-call', id: 'clip', seq: 1, toolCallId: 'clip',
  title: 'generate_video', tool: 'generate_video', server: 'media', status: 'running',
} as const;
const itemId = '00000000-0000-4000-8000-000000000103';
const receipt = {
  type: 'artifact.ready', jobId: 'clip-job', seq: 4, index: 0, kind: 'video',
  fileRef: { item_id: itemId, version: 1 }, filename: 'Clip.mp4', mimeType: 'video/mp4',
  durationSeconds: 5.02,
};
const user = { kind: 'message', id: 'request', seq: 0, role: 'user', text: 'Generate a short clip' } as const;
const steer = { kind: 'message', id: 'steer', seq: 2, role: 'user', text: 'Keep the original framing' } as const;

describe('video in the output grid', () => {
  it('keeps the original segment and slot across queueing, a follow-up and completion at phone width', async () => {
    const context = createChatContext({ locale: () => 'en-US' });
    context.setLayout({ preset: 'double', userGutter: 24, agentConversation: true });
    const state = createChatState(context);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:0;left:0;width:390px;height:700px';
    document.body.appendChild(host);
    const onOpenLink = vi.fn(() => true);
    const release = vi.fn();
    const resolveVideo = vi.fn(async () => ({ url: clip, release }));
    const view = createChatView({ context, state, parent: host, commands: { onOpenLink, resolveVideo } });
    const render = (items: TranscriptTurn['items']) => state.transcript.activeTurn.set({
      id: 'turn', seq: 0, initiator: 'user', startedAt: 100, items,
    });
    const tile = () => host.querySelector<HTMLElement>('[data-output-id="clip:video:0"]');
    const phase = () => tile()?.dataset.state;
    try {
      render([user, call]);
      await until('video in progress', phase, value => value === 'running');
      expect(tile()?.querySelector('[data-slot="output-pending"] [role="status"]')?.textContent).toBe('Generating…');
      expect(tile()?.querySelector('button')).toBeNull();

      render([user, { ...call, rawOutput: JSON.stringify({ type: 'job.updated', status: 'queued' }) }, steer]);
      await until('video queued', phase, value => value === 'queued');
      expect(tile()?.querySelector('[data-slot="output-pending"] [role="status"]')?.textContent).toBe('Queued');

      render([user, { ...call, status: 'done', rawOutput: JSON.stringify({ structuredContent: receipt }) }, steer]);
      await until('video ready', phase, value => value === 'ready');
      expect(tile()?.querySelector('[data-slot="output-pending"]')).toBeNull();
      const button = tile()?.querySelector('button');
      // The cover is the video's own first frame, read where it plays (design 12-03): no cover image is published.
      await until('video first frame', () => button?.querySelector('video'), Boolean);
      const cover = button?.querySelector('video');
      expect(resolveVideo).toHaveBeenCalledExactlyOnceWith(`gugu-file://${itemId}`);
      expect(cover!.preload).toBe('metadata');
      expect(cover!.muted).toBe(true);
      await until('first frame decoded', () => cover!.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && cover!.videoWidth > 0);
      expect(cover!.paused).toBe(true);
      const shown = cover!.getBoundingClientRect(), tileBox = cover!.parentElement!.getBoundingClientRect();
      expect([shown.width, shown.height]).toEqual([tileBox.width, tileBox.height]);
      expect(host.querySelectorAll('[data-output-id="clip:video:0"]')).toHaveLength(1);
      const boundary = host.querySelector('[data-agent-conversation-message="steer"]')!;
      expect(tile()!.compareDocumentPosition(boundary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(tile()!.getBoundingClientRect().width).toBeLessThanOrEqual(136);
      expect(button?.textContent).toBe('0:05');
      expect(button?.getAttribute('aria-label')).toBe('Open Clip.mp4');
      expect(onOpenLink).not.toHaveBeenCalled();
      button?.click();
      expect(onOpenLink).toHaveBeenCalledExactlyOnceWith(`gugu-file://${itemId}`);
      expect(release).not.toHaveBeenCalled();
    } finally {
      view.dispose();
      expect(release).toHaveBeenCalledOnce();
      state.dispose();
      context.dispose();
      host.remove();
    }
  });

  it('hydrates the original tile from the MCP text receipt if the provider drops structuredContent', () => {
    const parser = new AcpTranscriptParser({ sessionId: 'video-text-block' });
    parser.pushEvent(decodeV2SessionUpdate({
      sessionUpdate: 'tool_call', toolCallId: 'clip', title: 'mcp__gugu__generate_video',
      kind: 'other', status: 'in_progress',
    }), 1000);
    const started = parser.activeTurn?.items[0];
    if (started?.kind !== 'mcp-tool-call') throw new Error('MCP call did not enter the transcript');
    const tile = videoOutput(started, true, false);
    expect(tile?.status).toBe('running');

    parser.pushEvent(decodeV2SessionUpdate({
      sessionUpdate: 'tool_call_update', toolCallId: 'clip', status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: JSON.stringify(receipt) } }],
    }), 2000);
    const completed = parser.activeTurn?.items[0];
    if (completed?.kind !== 'mcp-tool-call') throw new Error('MCP result did not enter the transcript');
    expect(completed.rawOutput).toBeUndefined();
    expect(videoOutput(completed, false, false)).toMatchObject({
      id: tile?.id, status: 'ready', file: { href: `gugu-file://${itemId}` },
    });
  });

  it('requires the declared video tool and a ready video artifact with a valid file ID', () => {
    const result = (rawOutput: unknown) => videoOutput({ ...call, status: 'done', rawOutput: JSON.stringify(rawOutput) }, false, false);
    expect(videoOutput({ ...call, tool: 'app_check', rawOutput: JSON.stringify(receipt) }, true, false)).toBeUndefined();
    expect(result({ ...receipt, mimeType: 'image/png' })?.status).toBe('unavailable');
    expect(result({ ...receipt, fileRef: { item_id: `${itemId}?stamp=other` } })?.status).toBe('unavailable');
    expect(result({ type: 'job.failed' })?.status).toBe('failed');
    expect(videoOutput(call, false, true)?.status).toBe('cancelled');
  });
});
