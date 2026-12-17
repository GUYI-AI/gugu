import { measureNaturalWidth, prepareWithSegments } from '@chenglou/pretext';
import { buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx } from '@session-chat/core/define';
import { NARRATION_CODE_PAD_X, narrationIsTruncated, narrationParts, runLogType } from './conversation-body';

export function conversationTextTheme(ctx: MeasureCtx, size = 14, lineHeight = size === 14 ? 20 : 18, codeSize?: number) {
  const config = ctx.theme.config;
  const roles = { ...config.roles, body: { ...config.roles.body, size, lineHeight } };
  return buildChatTheme({ ...config, roles: codeSize ? { ...roles, 'inline-code': { ...roles['inline-code'], size: codeSize } } : roles }, ctx.theme.layout);
}

/** The progress line as painted: its text in the narration type, each inline code span in monospace with its padding. */
function narrationWidth(text: string, ctx: MeasureCtx): number {
  const type = runLogType(ctx.theme.layout?.phone);
  const fonts = conversationTextTheme(ctx, type.narration.size, type.narration.lineHeight, type.code).fonts;
  return narrationParts(text.replace(/\s+/g, ' ')).reduce((width, part) => width + (part.code ? 2 * NARRATION_CODE_PAD_X : 0)
    + measureNaturalWidth(prepareWithSegments(part.text, part.code ? fonts.inlineCode.font : fonts.body.font, { whiteSpace: 'pre-wrap' })), 0);
}

export function conversationTextWidth(text: string, ctx: MeasureCtx, size = 14): number {
  return measureNaturalWidth(prepareWithSegments(text.replace(/\s+/g, ' '), conversationTextTheme(ctx, size).fonts.body.font, { whiteSpace: 'pre-wrap' }));
}

/** The same width contract gates both the disclosure control and its measured body. */
export function conversationTextOverflow(text: string, ctx: MeasureCtx, width: number, size = 14): boolean {
  return !!text.trim() && conversationTextWidth(text, ctx, size) > Math.max(0, width);
}

export function narrationCanExpand(text: string, ctx: MeasureCtx): boolean {
  return narrationIsTruncated(text) || (!!text.trim() && narrationWidth(text, ctx) > Math.max(0, ctx.width - 20));
}
