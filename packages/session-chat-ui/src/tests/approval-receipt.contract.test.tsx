/** @jsxImportSource solid-js */
/** An answered approval in the transcript: the card that asked it, with the answer where the buttons were. */
import { SEGMENTERS } from '@session-chat/components/engine/unit-registry';
import { approvalReceiptUnitDef, type ApprovalReceipt } from '@session-chat/components/rows/tools/approval-receipt/approval-receipt.def';
import type { SegmentCtx } from '@session-chat/core/units';
import { defaultChatTranslator } from '@session-chat/localization';
import type { ChatApprovalReceipt, ToolNode } from '@session-chat/model';
import { describe, expect, it } from 'vitest';
import { makeContractCtx, renderAndMeasureUnit } from './contract';

const call: ToolNode = {
  kind: 'execute-tool-call', id: 't1:tool:c', seq: 0, toolCallId: 'c', title: 'ls', command: 'ls -la /work', status: 'done',
  approval: { title: 'ls', about: 'command', purpose: 'List the files', answer: 'reject_once', note: 'wait for me' },
};
const receipt: ChatApprovalReceipt = { kind: 'approval-receipt', id: 't1:tool:c:approval', call };

const rowCtx = {
  caches: {} as SegmentCtx['caches'], expanded: () => false, active: false, plan: () => null,
  translate: defaultChatTranslator, pendingToolCallIds: () => new Set<string>(), terminalSnapshot: () => null,
} satisfies SegmentCtx;

const refusedEdit: ChatApprovalReceipt = { kind: 'approval-receipt', id: 't1:tool:e:approval', call: {
  kind: 'unknown-tool-call', id: 't1:tool:e', seq: 1, toolCallId: 'e', title: 'Edit', name: 'Edit', toolKind: 'edit', status: 'error',
  approval: { title: 'Edit a.py', about: 'edit', files: ['/work/a.py'], answer: 'reject_once', diff: ['-print(1)', '+print(2)'] },
} };

/** A settled turn is segmented without the words of its rows: reading one there throws (`committed-groups`). */
function settledData(item: ChatApprovalReceipt = receipt): ApprovalReceipt {
  const denied = () => { throw new Error('read while segmenting a settled turn'); };
  const [row] = SEGMENTERS['approval-receipt'].segment(item, { ...rowCtx, settled: true, translate: denied, rowPresentation: rowCtx });
  return row.data as ApprovalReceipt;
}

describe('answered approval card', () => {
  it('draws what was asked and the answer, and reports the height it drew', async () => {
    const data = settledData();
    const ctx = makeContractCtx({ width: 640 });
    let text = '';
    const reading = await renderAndMeasureUnit(approvalReceiptUnitDef, data, ctx, (host) => {
      text = host.textContent ?? '';
      return {};
    });
    expect(text).toContain('List the files');
    expect(text).toContain('ls -la /work');
    expect(text).toContain(defaultChatTranslator('transcript.approval.refusedWith', { note: 'wait for me' }));
    expect(approvalReceiptUnitDef.measure(data, { ...ctx, expanded: ctx.isCollapsed }, {})).toBe(reading.dom);
  });

  it('keeps the file and the lines of a refused change, which the call itself does not hold', () => {
    expect(settledData(refusedEdit)).toMatchObject({ detail: '/work/a.py', diff: ['-print(1)', '+print(2)'] });
  });

  it('keeps the reason between what was asked and what it was about', async () => {
    const reason = 'The folder is outside the workspace';
    const data = settledData({ ...receipt, call: { ...call, approval: { ...call.approval!, description: reason } } });
    let said: string[] = [];
    await renderAndMeasureUnit(approvalReceiptUnitDef, data, makeContractCtx({ width: 640 }), (host) => {
      said = [...host.querySelector('[data-slot="approval-receipt"]')!.children].map((part) => part.textContent ?? '');
      return {};
    });
    expect(said[1]).toBe(reason);
    expect(said[2]).toContain('ls -la /work');
    const guess = (item: ApprovalReceipt) => approvalReceiptUnitDef.estimate!(item, makeContractCtx({ width: 640 }), {});
    expect(guess(data)).toBeGreaterThan(guess(settledData()));
  });

  it('does not repeat a reason the title already says', () => {
    const data = settledData({ ...receipt, call: { ...call, approval: { ...call.approval!, description: 'List the files' } } });
    expect(data.reason).toBeUndefined();
  });

  it('names the file of an answered read, whose call does not say it', () => {
    const read: ChatApprovalReceipt = { kind: 'approval-receipt', id: 't1:tool:r:approval', call: {
      kind: 'read-tool-call', id: 't1:tool:r', seq: 2, toolCallId: 'r', title: 'Read File', status: 'done',
      approval: { title: 'Read /etc/hosts', about: 'read', files: ['/etc/hosts'], answer: 'allow_once' },
    } };
    expect(settledData(read)).toMatchObject({ title: 'Read hosts', about: 'read', detail: '/etc/hosts' });
  });
});
