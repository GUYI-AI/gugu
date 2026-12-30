import { globalStyle, style } from '@vanilla-extract/css';
import { viewportTopFade } from '@session-chat/styles/effects.css';
import { vars } from '@session-chat/styles/theme.css';
import { chevron, collapseHeader, collapseHeaderLabel } from '@session-chat/components/primitives/collapse-header.css';
import { summaryChip } from '@session-chat/components/primitives/summary-chip.css';
import { toolRowCollapsible, toolChevronSlot, toolErrorIcon, toolName, toolPayloadLine, toolRow } from '../tools/tool/tool.css';
import { thinkingSummaryText } from '../thinking/thinking.css';

export const root = style({ position: 'relative', width: '86%' });
export const viewport = style({ fontVariantLigatures: 'none', position: 'relative', overflowY: 'auto', overflowX: 'hidden', scrollbarWidth: 'none', overflowAnchor: 'none' });
globalStyle(`${viewport}::-webkit-scrollbar`, { width: 0, height: 0, display: 'none' });
export const fade = style([viewportTopFade, { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 }]);

/** The window is capped: this says there is more below, as the top one says there is more above. */
export const fadeBottom = style({ position: 'absolute', bottom: 0, left: 0, right: 0, zIndex: 1, height: 24, pointerEvents: 'none',
  background: 'linear-gradient(to top, var(--chat-bg), transparent)', transition: 'opacity 120ms ease' });

/** Second level: one left edge, one type size, the disclosure mark after the words, the failure mark beside its command. */
export const processIcon = style({ position: 'absolute', marginLeft: -20, display: 'grid', alignItems: 'center', color: vars.fgMuted, pointerEvents: 'none' });
globalStyle(`${processIcon} svg`, { width: 14, height: 14 });
export const child = style({ position: 'relative', color: vars.fgMuted, vars: { [vars.typeCodeFontSize]: '12px', [vars.typeBodyFontSize]: '13px', [vars.fgPassive]: vars.fgMuted } });
const own = `[data-chat-root][data-agent-conversation="true"] ${child}`;
for (const label of [collapseHeader, toolName]) globalStyle(`${own} ${label}`, { fontSize: vars.typeBodyFontSize, lineHeight: '20px' });
globalStyle(`${own} ${toolRow}`, { gap: 8 });
globalStyle(`${own} ${collapseHeader}`, { gap: 8 });
globalStyle(`${own} ${collapseHeaderLabel}`, { flexShrink: 0 });
globalStyle(`${own} [data-conversation-step] ${collapseHeaderLabel}`, { flexShrink: 1 });
globalStyle(`${own} ${collapseHeader} ${chevron}`, { order: 1, marginLeft: -4 });
globalStyle(`${own} ${toolChevronSlot}`, { order: 2, width: 12, marginLeft: -4 });
globalStyle(`${own} ${toolErrorIcon}`, { order: 1, marginLeft: 0 });
globalStyle(`${own} ${summaryChip}`, { fontFamily: vars.typeCodeFontFamily, fontSize: 12, lineHeight: '20px', padding: 0, background: 'none', opacity: 1 });
globalStyle(`${own} ${thinkingSummaryText}`, { opacity: 1 });
globalStyle(`${own} ${toolPayloadLine}`, { color: vars.fgMuted });

// Keep disclosure buttons and their keyboard/ARIA behavior; hierarchy is spatial.
globalStyle(`${viewport} :is(${chevron}, ${toolChevronSlot})`, { display: 'none' });

const hovered = (row: string) => globalStyle(row, { '@media': { '(hover: hover)': { color: vars.fg } } });
hovered(`${own} ${toolRowCollapsible}:hover`);
hovered(`${own} ${toolRowCollapsible}:hover ${summaryChip}`);
hovered(`${own} ${toolRowCollapsible}:hover ${toolName}`);
hovered(`${own} ${collapseHeader}[data-collapse-id]:hover`);
hovered(`${own} ${collapseHeader}[data-collapse-id]:hover ${thinkingSummaryText}`);
hovered(`[data-chat-root][data-agent-conversation="true"] ${viewport} :is([data-slot="tool-run"], [data-slot="compaction-step"]) ${collapseHeader}[data-collapse-id]:hover`);
