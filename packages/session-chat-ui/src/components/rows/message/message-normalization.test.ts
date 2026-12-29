// @vitest-environment jsdom
import { presentedMessage } from '@session-chat/state/delivery-presentation';
import { createChatCaches } from '@session-chat/core/caches';
import { buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { defaultChatTranslator } from '@session-chat/localization';
import { receiptText } from '@session-chat/state/message-presentation';
import { describe, expect, it, vi } from 'vitest';
import { measureMessage, messageUnitDef, normalizeMessage, messageFromItem } from './message.def';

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
        { messageId: 'm2', name: 'report.txt', href: 'gugu-file://file-2' },
        { messageId: 'm3', name: 'summary.txt', caption: 'Third', href: 'gugu-message-file://m3' },
      ],
    });

    expect(result.text).toBe('First\n\nThird');
    expect(result.attachments).toEqual([
      { id: 'gugu-message-file://m1', name: 'diagram.png', kind: 'image', href: 'gugu-message-file://m1' },
      { id: 'gugu-message-file://m2', name: 'report.txt', kind: 'file', href: 'gugu-file://file-2' },
      { id: 'gugu-message-file://m3', name: 'summary.txt', kind: 'file', href: 'gugu-message-file://m3' },
    ]);
  });
});

describe('message measurement dispatch', () => {
  it('uses a single answer row without measuring the input text', () => {
    const ctx = measureContext();
    const parseText = vi.spyOn(ctx.caches, 'parseBlocks');
    const row = normalizeMessage({ ...sample, text: '<gugu_question_answer>\n{"state":"answered","answers":[{"selected":["Yes"]}]}\n</gugu_question_answer>' });

    expect(row.receipt).toEqual({ kind: 'question-answer', key: 'transcript.questionAnswered', answers: ['Yes'] });
    expect(measureMessage(row, ctx, messageUnitDef.vars!)).toBe(24);
    expect(parseText).not.toHaveBeenCalled();
  });

  it.each([
    ['"state":"answered","answers":[{"selected":["Yes"]},{"selected":[],"skipped":true}]', 'You answered: Yes / (skipped)'],
    ['"state":"discuss"', 'You answered: Discuss first'],
  ])('words a skip and a put-off in the reader\'s language (%s)', (fact, line) => {
    const row = normalizeMessage({ ...sample, text: `<gugu_question_answer>\n{${fact}}\n</gugu_question_answer>` });
    expect(receiptText(row.receipt!, defaultChatTranslator)).toBe(line);
  });

  const instructions = 'This is the actual outcome of the original human request. Pending was not approval. Continue only the corresponding work.';
  const delivered = (result: unknown, tool = 'app_install') => '<gugu_human_tool_result>\n'
    + JSON.stringify({ tool, request_id: 'request', state: 'finished', result }) + '\n</gugu_human_tool_result>\n' + instructions;
  it.each([
    [{ installed: true, outcome: 'confirmed' }, 'Installed Calendar'],
    [{ installed: true, outcome: 'installed_from_card' }, 'Installed Calendar'],
    [{ installed: false, outcome: 'declined' }, 'Declined installation of Calendar'],
    [{ installed: false, outcome: 'timeout' }, 'Installation request for Calendar expired'],
    [{ installed: false, outcome: 'dismissed' }, 'Did not install Calendar'],
  ] as const)('projects the actual installation result %s', (result, label) => {
    const row = normalizeMessage({ ...sample, text: delivered({ ...result, name: 'Calendar' }) });
    expect(row.receipt?.kind).toBe('human-tool-result');
    expect(defaultChatTranslator(row.receipt!.key, row.receipt!.values)).toBe(label);
    expect(measureMessage(row, measureContext(), messageUnitDef.vars!)).toBe(24);
  });
  it('keeps other App results neutral and leaves quoted, malformed and assistant text alone', () => {
    const text = delivered({ state: 'ended' }, 'app_manage');
    expect(normalizeMessage({ ...sample, text }).receipt?.key).toBe('transcript.appResultReceived');
    expect(normalizeMessage({ ...sample, role: 'assistant', text }).receipt).toBeUndefined();
    for (const body of ['See ' + text, text + '\nMy words', text.replace('finished', 'pending'), text.replace('{', '!')]) {
      expect(normalizeMessage({ ...sample, text: body }).receipt).toBeUndefined();
    }
  });

  it('leaves a standalone pasted result example without host instructions in the owner bubble', () => {
    const text = delivered({ installed: true, name: 'Calendar' }).split('\n').slice(0, 3).join('\n');
    const row = normalizeMessage({ ...sample, text });
    expect(row.receipt).toBeUndefined();
    expect(row.text).toBe(text);
  });

  it('requires the exact picture trailer and keeps extra words in the owner bubble', () => {
    const pictures = [{ label: 'Photo 1', mime_type: 'image/png', file_path: '/fixtures/Photo 1.png' }];
    const text = '<gugu_human_tool_result>\n'
      + JSON.stringify({ tool: 'app_manage', request_id: 'request', state: 'finished', result: {}, pictures })
      + '\n</gugu_human_tool_result>\n' + instructions
      + '\nRead the attached local pictures to inspect the result:\n@[Photo 1](</fixtures/Photo 1.png>)';
    expect(normalizeMessage({ ...sample, text }).receipt?.key).toBe('transcript.appResultReceived');
    for (const body of [text + '\nMy words', text.replace('](</fixtures/Photo 1.png>)', '](wrong)'), text.split('\n').slice(0, 4).join('\n')]) {
      expect(normalizeMessage({ ...sample, text: body }).receipt).toBeUndefined();
    }
  });

  it('keeps non-host JSON in a quoted example even with the standard instructions', () => {
    const text = delivered({ installed: true, name: 'Calendar' });
    for (const body of [
      text.replace('{"tool":', '{"example":true,"tool":'),
      text.replace('{"tool":"app_install","request_id":"request"', '{"request_id":"request","tool":"app_install"'),
      text.replace('{"tool":', '{"tool": '),
    ]) {
      expect(normalizeMessage({ ...sample, text: body }).receipt).toBeUndefined();
    }
  });

  it.each([
    ['two\r\nlines', 'two\r\nlines'],
    ['Image [1]_file', 'Image \\[1\\]_file'],
    ['Image [1]_file', 'Image &#91;1&#93;\\_file'],
  ])('reads the recorded picture label %s written as %s', (label, written) => {
    const pictures = [{ label, mime_type: 'image/png', file_path: '/fixtures/Photo 1.png' }];
    const text = '<gugu_human_tool_result>\n'
      + JSON.stringify({ tool: 'app_manage', request_id: 'request', state: 'finished', result: {}, pictures })
      + '\n</gugu_human_tool_result>\n' + instructions
      + '\nRead the attached local pictures to inspect the result:\n@[' + written + '](</fixtures/Photo 1.png>)';
    expect(normalizeMessage({ ...sample, text }).receipt?.key).toBe('transcript.appResultReceived');
    expect(normalizeMessage({ ...sample, text: text + '\nMy words' }).receipt).toBeUndefined();
  });

  it('reserves the footer only for the final assistant reply', () => {
    const ctx = measureContext();
    const row: ChatMessage = { ...sample, role: 'assistant', text: '' };
    const vars = messageUnitDef.vars!;

    expect(measureMessage(row, { ...ctx, finalReplyId: 'some-other-reply' }, vars)).toBe(ctx.theme.fonts.body.lineHeight);
    expect(measureMessage(row, { ...ctx, finalReplyId: row.id }, vars)).toBe(ctx.theme.fonts.body.lineHeight + vars.footerH);
  });
});

it.each(['user', 'assistant'] as const)('projects publication failure without changing %s engine receipts or source metadata', role => {
  const receipt = { state: 'accepted' as const };
  const source = Object.freeze({ ...sample, role, sendStatus: receipt, _meta: Object.freeze({ guguPublicationId: 'publication-one' }) });
  const ctx = { actor: () => null, expanded: () => false, plan: () => null, translate: defaultChatTranslator, pendingToolCallIds: () => new Set<string>(), terminalSnapshot: () => null, active: false, caches: createChatCaches(), nativePublicationFailures: new Set(['publication-one']) };
  const view = messageFromItem(source, ctx);
  expect(view.publicationFailed).toBe(true);
  expect(view.sendStatus).toBe(receipt);
  expect(source).not.toHaveProperty('publicationFailed');
  expect(messageFromItem(source, { ...ctx, nativePublicationFailures: new Set() }).publicationFailed).toBe(false);
});
it('labels voice delegations from source metadata only, leaving the original intact', () => {
  const ctx = { expanded: () => false, plan: () => null, translate: defaultChatTranslator, pendingToolCallIds: () => new Set<string>(), terminalSnapshot: () => null, active: false, caches: createChatCaches() };
  const source = { ...sample, _meta: { guguVoiceDelegation: true } };
  const settled = { ...ctx, rowPresentation: ctx, translate: () => { throw new Error('live read during projection'); } };
  const row = messageFromItem(source, settled);
  expect(row.text).toBe('Read this');
  expect(presentedMessage(row).text).toBe('Voice task relayed by the live model\nRead this');
  expect(messageFromItem(sample, ctx).text).toBe(source.text);
});

it('matches a pending input by its existing admission alias', () => {
  const source = { ...sample, id: 'input-one', _meta: { guguClientMessageId: 'input-one' } };
  expect(messageFromItem(source, { actor: () => null, expanded: () => false, plan: () => null, translate: defaultChatTranslator, pendingToolCallIds: () => new Set<string>(), terminalSnapshot: () => null, active: true, caches: createChatCaches(), nativePublicationFailures: new Set(['input-one']) }).publicationFailed).toBe(true);
});
