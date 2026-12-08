/** @jsxImportSource solid-js */
import { describe, expect, it } from 'vitest';
import type { ApprovalRecord } from '@gugu/session-core/session-record/contract';
import { approvalRecordUnitDef, type ApprovalRecordItem } from '../components/rows/approval-record/approval-record.def';
import { makeContractCtx, renderAndMeasureUnit } from './contract';

const record = (patch: Partial<ApprovalRecord> = {}): ApprovalRecordItem => ({
  id: 'approval:req-1',
  record: { requestId: 'req-1', tool: 'Bash', detail: 'rm -rf build && pnpm build', outcome: 'allowed', answeredBy: 'desktop', at: 1, ...patch },
});

/** Text a row shows in one slot, with the measured soft wraps folded back to spaces. */
const textOf = (host: HTMLElement, slot: string) => host.querySelector(`[data-slot="${slot}"]`)?.textContent?.replace(/\s+/g, ' ') ?? null;

describe('an answered approval leaves one line where it was asked', () => {
  it.each([
    ['allowed', 'You allowed Bash'],
    ['allowed-session', 'You allowed Bash for this session'],
    ['denied', 'You denied Bash'],
    ['cancelled', 'Request for Bash cancelled'],
  ] as const)('%s reads as the person’s act', async (outcome, words) => {
    let text: string | null = null;
    const reading = await renderAndMeasureUnit(approvalRecordUnitDef, record({ outcome }), makeContractCtx({ width: 600 }), (host) => {
      text = textOf(host, 'approval-record-sentence');
      return {};
    });
    expect(reading.dom).toBe(reading.computed);
    expect(text).toBe(words);
  });

  it('shows the words sent with a denial under the line, and the command only when opened', async () => {
    const item = record({ outcome: 'denied', note: 'Use the existing build output instead of rebuilding.' });
    let note: string | null = null;
    const closed = await renderAndMeasureUnit(approvalRecordUnitDef, item, makeContractCtx({ width: 320 }), (host) => {
      note = textOf(host, 'approval-record-note');
      return {
        detail: host.querySelector('[data-slot="approval-record-detail"]') ? 1 : 0,
        expanded: host.querySelector('[data-collapse-id]')?.getAttribute('aria-expanded') === 'true' ? 1 : 0,
      };
    });
    expect(closed.dom).toBe(closed.computed);
    expect(note).toBe(item.record.note);
    expect(closed.inspected).toEqual({ detail: 0, expanded: 0 });

    let detail: string | null = null;
    const open = await renderAndMeasureUnit(approvalRecordUnitDef, item, makeContractCtx({ width: 320, isCollapsed: () => true, expanded: () => true }), (host) => {
      detail = textOf(host, 'approval-record-detail');
      return {};
    });
    expect(open.dom).toBe(open.computed);
    expect(detail).toContain('rm -rf build');
    expect(open.computed).toBeGreaterThan(closed.computed);
  });

  it('is not a toggle when there is nothing to open', async () => {
    const reading = await renderAndMeasureUnit(approvalRecordUnitDef, record({ detail: undefined }), makeContractCtx({ width: 600 }), (host) => ({
      toggle: host.querySelector('[data-collapse-id]') ? 1 : 0,
    }));
    expect(reading.dom).toBe(reading.computed);
    expect(reading.inspected).toEqual({ toggle: 0 });
  });
});
