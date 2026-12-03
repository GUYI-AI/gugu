/**
 * Characterization tests for the store's pure helpers: they pin what the helpers do today, so moving them
 * cannot change a queued prompt's placeholder turn or how a landed prompt is recognised.
 */
import { describe, expect, it } from 'vitest';
import type { QueuedPrompt } from '@gugu/session-core/acp/client';
import type { TranscriptTurn } from '@gugu/session-chat-ui';
import { containsUserPrompt, queuedPromptTurn } from './acp-chat-store-helpers';

function prompt(overrides: Partial<QueuedPrompt> = {}): QueuedPrompt {
  return { id: 'p1', text: 'hello', createdAt: 1, updatedAt: 1, ...overrides };
}

function turnWith(items: Array<{ id: string; role: 'user' | 'assistant'; text: string }>): TranscriptTurn {
  return {
    id: 't1',
    seq: 1,
    initiator: 'user',
    items: items.map((item) => ({ kind: 'message' as const, seq: 1, ...item })),
  };
}

describe('queuedPromptTurn', () => {
  it('draws a text-only prompt as one user message in a queued turn', () => {
    expect(queuedPromptTurn(prompt())).toEqual({
      id: 'queued:p1',
      seq: 0,
      initiator: 'user',
      items: [{ kind: 'message', id: 'p1', seq: 0, role: 'user', text: 'hello' }],
    });
  });

  it('leaves out empty files, annotations and attachments', () => {
    const item = queuedPromptTurn(prompt({ files: [], annotations: [], attachments: [] })).items[0];
    expect(Object.keys(item).sort()).toEqual(['id', 'kind', 'role', 'seq', 'text']);
  });

  it('keeps files and annotations as given', () => {
    const files: NonNullable<QueuedPrompt['files']> = [{ itemId: 'f1', name: 'a.txt', mimeType: 'text/plain', sizeBytes: 3, promptText: '[附件] a.txt (text/plain)' }];
    const annotations: NonNullable<QueuedPrompt['annotations']> = [{ number: 1, target: 'line 2', comment: 'why?', promptText: 'hello' }];
    const item = queuedPromptTurn(prompt({ files, annotations })).items[0] as { files?: unknown; annotations?: unknown };
    expect(item.files).toBe(files);
    expect(item.annotations).toBe(annotations);
  });

  it('names attachments: a stored one by its id, a local file by position; unnamed ones by their number', () => {
    const item = queuedPromptTurn(
      prompt({
        attachments: [
          { type: 'attachment', id: 'att-9', mimeType: 'image/png', name: 'shot.png' },
          { type: 'local-file', originalPath: '/tmp/b.jpg', mimeType: 'image/jpeg' },
        ],
      })
    ).items[0] as { attachments?: unknown };
    expect(item.attachments).toEqual([
      { id: 'att-9', name: 'shot.png', mimeType: 'image/png' },
      { id: 'p1-image-1', name: 'image-2', mimeType: 'image/jpeg' },
    ]);
  });
});

describe('containsUserPrompt', () => {
  it('is false without a turn', () => {
    expect(containsUserPrompt(null, prompt())).toBe(false);
  });

  it('finds the prompt by its id or by its text among user messages', () => {
    expect(containsUserPrompt(turnWith([{ id: 'p1', role: 'user', text: 'other' }]), prompt())).toBe(true);
    expect(containsUserPrompt(turnWith([{ id: 'x', role: 'user', text: 'hello' }]), prompt())).toBe(true);
  });

  it('ignores assistant messages and non-matching user messages', () => {
    expect(containsUserPrompt(turnWith([{ id: 'p1', role: 'assistant', text: 'hello' }]), prompt())).toBe(false);
    expect(containsUserPrompt(turnWith([{ id: 'x', role: 'user', text: 'other' }]), prompt())).toBe(false);
  });
});
