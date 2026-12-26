/** @jsxImportSource solid-js */
/**
 * The folder went to another branch while this agent was at work (gugu-dev: review page, local first). The agent is told
 * with a Gugu notice (`ref="branch"`), and the person reads that same sentence here: one line between two rules, as every
 * other thing that happened to the session reads, ❌ a bubble on the right (the person did not say it).
 */
import type { MeasureCtx, RenderCtx } from '@session-chat/core/define';
import type { ChatMessage } from '@session-chat/model';
import { readableLabel } from '../readable-label';
import { boundaryLabel, boundaryRow, boundaryRule } from '../boundary/boundary.css';

const ROW_H = 24;

export const isBranchNotice = (item: ChatMessage): boolean => item.role === 'user'
  && item.guguDelivery?.segments.length === 1 && isBranchSegment(item.guguDelivery.segments[0]!);

export const isBranchSegment = ({ facts }: { facts: { route: string; ref: string | null } | null }): boolean =>
  facts?.route === 'system' && facts.ref === 'branch';

const words = (item: ChatMessage, ctx: MeasureCtx) => readableLabel(item.guguDelivery!.body, ctx, ctx.width - 20);

export const branchNoticeHeight = (item: ChatMessage, ctx: MeasureCtx): number => Math.max(ROW_H, words(item, ctx).height + 6);

export function BranchNotice(props: { data: ChatMessage; ctx: RenderCtx }) {
  const measure = () => props.ctx.measureCtx!();
  const layout = () => words(props.data, measure());
  return (
    <div data-slot="branch-notice" role="separator" aria-label={props.data.guguDelivery!.body} class={boundaryRow}
      style={{ height: `${branchNoticeHeight(props.data, measure())}px` }}>
      <span aria-hidden="true" class={boundaryRule} />
      <span class={boundaryLabel} style={{ 'flex-shrink': 0, width: `${Math.min(layout().width, measure().width - 20)}px` }}>{layout().text}</span>
      <span aria-hidden="true" class={boundaryRule} />
    </div>
  );
}
