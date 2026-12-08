/** @jsxImportSource solid-js */
/**
 * approval-record —— 一次工具审批回答以后，在请求出现的位置留下的那一行（规格 agent-dm-rendering 第三节第 3 条，照 Orca）。
 *
 * 「你允许了 Bash」「你允许了 Bash（本次会话）」「你拒绝了 Bash」；拒绝时附的那句话画在下面的引用条里，
 * 有命令时整行可点，展开看命令。这一行只管自己长什么样；它在时间线上的位置、它闭合段落，归时间线。
 * 数据是 `toApprovalRecord(settlement)` 算出的纯数据，随整轮写进宿主日志。
 */
import { Show } from 'solid-js';
import { measureSoftWrap, applySoftWraps } from '@session-chat/core/measure/soft-wrap';
import type { MeasureCtx } from '@session-chat/core/define';
import { defineUnit } from '@session-chat/core/units';
import { useChatTranslator, type ChatTranslator } from '@session-chat/localization';
import { IconChevronDown } from '@session-chat/components/primitives/icons';
import { IconShieldAlert } from '@session-chat/components/primitives/icons/IconShieldAlert';
import { IconCheck } from '@session-chat/components/primitives/icons/IconCheck';
import { IconX } from '@session-chat/components/primitives/icons/IconX';
import type { ApprovalRecord } from '@gugu/session-core/session-record/contract';
import { readableLabel, rowTranslator } from '../readable-label';
import * as css from './approval-record.css';

/** The timeline's element for one answered approval. */
export type ApprovalRecordItem = { id: string; record: ApprovalRecord };

const LINE_PAD = 6;
const INDENT = 20;
const CHEVRON = 22;
const DETAIL_CHROME = 18; // padding 8 + 8, border 1 + 1
const DETAIL_MAX_LINES = 12;
const GAP = 4;

export function approvalRecordSentence(record: ApprovalRecord, translate: ChatTranslator): string {
  const tool = record.tool;
  switch (record.outcome) {
    case 'allowed': return translate('transcript.approvalAllowed', { tool });
    case 'allowed-session': return translate('transcript.approvalAllowedSession', { tool });
    case 'denied': return translate('transcript.approvalDenied', { tool });
    case 'answered': return translate('transcript.approvalAnswered', { tool, answer: record.answer ?? '' });
    case 'cancelled': return translate('transcript.approvalCancelled', { tool });
  }
}

function layout(item: ApprovalRecordItem, ctx: MeasureCtx, open: boolean) {
  const { record } = item;
  const hasDetail = !!record.detail;
  const sentence = readableLabel(approvalRecordSentence(record, rowTranslator(ctx)), ctx, ctx.width - INDENT - (hasDetail ? CHEVRON : 0));
  const note = record.note ? readableLabel(record.note, ctx, ctx.width - INDENT - 10) : null;
  let detail: { text: string; height: number } | null = null;
  if (hasDetail && open) {
    const code = ctx.theme.fonts.code;
    const wrap = measureSoftWrap(record.detail!, Math.max(1, ctx.width - INDENT - DETAIL_CHROME), code.font);
    detail = { text: applySoftWraps(record.detail!, wrap.softWrapOffsets), height: Math.min(wrap.visualLineCount, DETAIL_MAX_LINES) * code.lineHeight + DETAIL_CHROME };
  }
  const height = sentence.height + LINE_PAD + (note ? GAP + note.height : 0) + (detail ? GAP + detail.height : 0);
  return { sentence, note, detail, height };
}

export const approvalRecordUnitDef = defineUnit<ApprovalRecordItem, Record<string, never>>({
  kind: 'approval-record',
  margin: { top: 8, bottom: 8 },
  vars: {},
  measure: (item, ctx) => layout(item, ctx, ctx.expanded(item.id)).height,
  Render(props) {
    const translate = useChatTranslator();
    const open = () => !!props.data.record.detail && props.ctx.viewState.isCollapsed(props.data.id);
    const shape = () => layout(props.data, props.ctx.measureCtx!(), open());
    const code = () => props.ctx.measureCtx!().theme.fonts.code;
    return (
      <div data-slot="approval-record" data-outcome={props.data.record.outcome} style={{ height: `${shape().height}px` }}>
        <div
          class={css.line}
          role={props.data.record.detail ? 'button' : undefined}
          tabIndex={props.data.record.detail ? 0 : undefined}
          data-collapse-id={props.data.record.detail ? props.data.id : undefined}
          aria-expanded={props.data.record.detail ? open() : undefined}
          title={props.data.record.detail ? translate(open() ? 'transcript.approvalHideDetail' : 'transcript.approvalShowDetail') : undefined}
        >
          <span class={css.icon}>
            {props.data.record.outcome === 'allowed' || props.data.record.outcome === 'allowed-session' ? <IconCheck />
              : props.data.record.outcome === 'denied' ? <IconX /> : <IconShieldAlert />}
          </span>
          <span data-slot="approval-record-sentence" class={css.label}>{shape().sentence.text}</span>
          <Show when={props.data.record.detail}>
            <span class={css.chevron} data-open={open() ? '' : undefined}><IconChevronDown /></span>
          </Show>
        </div>
        <Show when={shape().note}>
          {(note) => <div data-slot="approval-record-note" class={css.note} style={{ 'margin-top': `${GAP}px` }}>{note().text}</div>}
        </Show>
        <Show when={shape().detail}>
          {(detail) => (
            <div data-slot="approval-record-detail" class={css.detail}
              style={{ 'margin-top': `${GAP}px`, height: `${detail().height}px`, 'font-size': `${code().size}px`, 'line-height': `${code().lineHeight}px` }}>
              {detail().text}
            </div>
          )}
        </Show>
      </div>
    );
  },
});
