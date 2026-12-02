// @vitest-environment jsdom
import { createChatCaches } from '@session-chat/core/caches';
import { buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { describe, expect, it, vi } from 'vitest';
import { measureMessage, messageUnitDef, normalizeMessage } from './message.def';

const sample: ChatMessage = { kind: 'message', id: 'row', role: 'user', text: 'Read this' };

function measureContext(): MeasureCtx {
  return { theme: buildChatTheme(), caches: createChatCaches(), width: 480, isCollapsed: () => false, expanded: () => false };
}

describe('message presentation inputs', () => {
  it('hands a file-only owner notification to the host without duplicating the filename', () => {
    const file = { path: 'attachments/report.txt', name: 'report.txt', mimeType: 'text/plain', sizeBytes: 8, sha256: 'a'.repeat(64) };
    const result = normalizeMessage({
      ...sample,
      role: 'assistant',
      text: file.name,
      ownerNotification: {
        requestId: '00000000-0000-4000-8000-000000000001',
        requestHash: 'request',
        files: [file],
      },
    });

    expect(result.sentMessages).toHaveLength(1);
    expect(result.sentMessages?.[0]).toMatchObject({
      content_type: 'attachment',
      session_file: { path: file.path, sha256: file.sha256 },
    });
    expect(result.attachments).toBeUndefined();
  });

  it('joins sent-file captions in order and keeps each source link', () => {
    const result = normalizeMessage({
      ...sample,
      sentAttachments: [
        { messageId: 'm1', name: 'diagram.png', kind: 'image', caption: 'First', href: 'gugu-message-file://m1' },
        { messageId: 'm2', name: 'report.txt', href: 'gugu-file://file-2?v=6' },
        { messageId: 'm3', name: 'summary.txt', caption: 'Third', href: 'gugu-message-file://m3' },
      ],
    });

    expect(result.text).toBe('First\n\nThird');
    expect(result.attachments).toEqual([
      { id: 'gugu-message-file://m1', name: 'diagram.png', kind: 'image', href: 'gugu-message-file://m1' },
      { id: 'gugu-message-file://m2', name: 'report.txt', kind: 'file', href: 'gugu-file://file-2?v=6' },
      { id: 'gugu-message-file://m3', name: 'summary.txt', kind: 'file', href: 'gugu-message-file://m3' },
    ]);
  });
});

describe('message measurement dispatch', () => {
  it('uses a single answer row without measuring the input text', () => {
    const ctx = measureContext();
    const parseText = vi.spyOn(ctx.caches, 'parseBlocks');
    const row = normalizeMessage({ ...sample, questionAnswer: { answer: 'Yes' } });

    expect(row.questionAnswer).toEqual({ answer: 'Yes' });
    expect(measureMessage(row, ctx, messageUnitDef.vars!)).toBe(24);
    expect(parseText).not.toHaveBeenCalled();
  });

  it('reserves the footer only for the final assistant reply', () => {
    const ctx = measureContext();
    const row: ChatMessage = { ...sample, role: 'assistant', text: '' };
    const vars = messageUnitDef.vars!;

    expect(measureMessage(row, { ...ctx, finalReplyId: 'some-other-reply' }, vars)).toBe(ctx.theme.fonts.body.lineHeight);
    expect(measureMessage(row, { ...ctx, finalReplyId: row.id }, vars)).toBe(ctx.theme.fonts.body.lineHeight + vars.footerH);
  });
});
