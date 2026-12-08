/** @jsxImportSource solid-js */
import { describe, expect, it } from 'vitest';
import type { ApprovalRecord } from '@gugu/session-core/session-record/contract';
import { approvalRecordUnitDef, type ApprovalRecordItem } from '../components/rows/approval-record/approval-record.def';
import { makeContractCtx, renderAndMeasureUnit } from './contract';

const record = (patch: Partial<ApprovalRecord> = {}): ApprovalRecordItem => ({
  id: 'approval:req-1',
  record: { requestId: 'req-1', tool: 'Bash', detail: 'rm -rf build && pnpm build', outcome: 'allowed', answeredBy: 'desktop', at: 1, ...patch },
});

const sentence = (host: HTMLElement) => host.querySelector('[data-slot="approval-record-sentence"]')!.textContent;

describe('an answered approval leaves one line where it was asked', () => {
  it.each([
    ['allowed', 'You allowed Bash'],
    ['allowed-session', 'You allowed Bash for this session'],
    ['denied', 'You denied Bash'],
    ['cancelled', 'Request for Bash cancelled'],
  ] as const)('%s reads as the person’s act', async (outcome, words) => {
    const reading = await renderAndMeasureUnit(approvalRecordUnitDef, record({ outcome }), makeContractCtx({ width: 600 }), (host) => ({ text: sentence(host) }));
    expect(reading.dom).toBe(reading.computed);
    expect(reading.inspected).toEqual({ text: words });
  });

  it('shows the words sent with a denial under the line, and the command only when opened', async () => {
    const item = record({ outcome: 'denied', note: 'Use the existing build output instead of rebuilding.' });
    const closed = await renderAndMeasureUnit(approvalRecordUnitDef, item, makeContractCtx({ width: 320 }), (host) => ({
      note: host.querySelector('[data-slot="approval-record-note"]')?.textContent?.replace(/\s+/g, ' ') ?? null,
      detail: host.querySelector('[data-slot="approval-record-detail"]') !== null,
      expanded: host.querySelector('[data-collapse-id]')?.getAttribute('aria-expanded') ?? null,
    }));
    expect(closed.dom).toBe(closed.computed);
    expect(closed.inspected).toEqual({ note: item.record.note, detail: false, expanded: 'false' });

    const open = await renderAndMeasureUnit(approvalRecordUnitDef, item, makeContractCtx({ width: 320, isCollapsed: () => true, expanded: () => true }), (host) => ({
      detail: host.querySelector('[data-slot="approval-record-detail"]')?.textContent ?? null,
    }));
    expect(open.dom).toBe(open.computed);
    expect(open.inspected.detail?.replace(/\s+/g, ' ')).toContain('rm -rf build');
    expect(open.computed).toBeGreaterThan(closed.computed);
  });

  it('is not a toggle when there is nothing to open', async () => {
    const reading = await renderAndMeasureUnit(approvalRecordUnitDef, record({ detail: undefined }), makeContractCtx({ width: 600 }), (host) => ({
      toggle: host.querySelector('[data-collapse-id]') !== null,
    }));
    expect(reading.dom).toBe(reading.computed);
    expect(reading.inspected).toEqual({ toggle: false });
  });
});
