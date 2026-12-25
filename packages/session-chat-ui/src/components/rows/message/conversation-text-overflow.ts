import { measureNaturalWidth, prepareWithSegments } from '@chenglou/pretext';
import { buildChatTheme } from '@session-chat/core/config';
import type { MeasureCtx } from '@session-chat/core/define';
import { PROCESS_TEXT_X, surfaceOf } from './conversation-body-theme';
import { measureSoftWrap } from '@session-chat/core/measure/soft-wrap';
import { NARRATION_CODE_PAD_X, conversationNarrationText, narrationIsTruncated, narrationParts, runLogType } from './conversation-body';

export function conversationTextTheme(ctx: MeasureCtx, size = 14, lineHeight = size === 14 ? 20 : 18, codeSize?: number) {
  const config = ctx.theme.config;
  const roles = { ...config.roles, body: { ...config.roles.body, size, lineHeight } };
  return buildChatTheme({ ...config, roles: codeSize ? { ...roles, 'inline-code': { ...roles['inline-code'], size: codeSize } } : roles }, ctx.theme.layout);
}

type NarrationPreview = { lines: { text: string; code: boolean }[][]; clipped: boolean };

/**
 * The folded progress line as painted: broken off screen at the narration type, at most `narrationLines` lines;
 * the last one ellipsizes whatever is left. Inline code is narrower room: its padding and its monospace growth
 * come off the width, so a measured line never overflows once painted.
 */
export function narrationPreview(text: string, ctx: MeasureCtx): NarrationPreview {
  const type = runLogType(ctx.theme.layout?.phone);
  const fonts = conversationTextTheme(ctx, type.narration.size, type.narration.lineHeight, type.code).fonts;
  const parts = narrationParts(conversationNarrationText(text));
  const plain = parts.map(part => part.text).join('');
  const natural = (value: string, font: string) => measureNaturalWidth(prepareWithSegments(value, font, { whiteSpace: 'pre-wrap' }));
  const codeGrowth = parts.reduce((total, part) => total + (part.code
    ? 2 * NARRATION_CODE_PAD_X + Math.max(0, natural(part.text, fonts.inlineCode.font) - natural(part.text, fonts.body.font)) : 0), 0);
  const breaks = measureSoftWrap(plain, ctx.width - PROCESS_TEXT_X[surfaceOf(ctx)] - codeGrowth, fonts.body.font).softWrapOffsets;
  const kept = breaks.slice(0, type.narrationLines - 1);
  const lines = [...kept, plain.length].map((end, index) => {
    const start = index ? kept[index - 1] : 0;
    let at = 0;
    return parts.flatMap(part => {
      const from = Math.max(start, at), to = Math.min(end, at + part.text.length);
      const piece = to > from ? [{ text: part.text.slice(from - at, to - at), code: part.code }] : [];
      at += part.text.length;
      return piece;
    });
  });
  return { lines, clipped: breaks.length > kept.length };
}

export function conversationTextWidth(text: string, ctx: MeasureCtx, size = 14): number {
  return measureNaturalWidth(prepareWithSegments(text.replace(/\s+/g, ' '), conversationTextTheme(ctx, size).fonts.body.font, { whiteSpace: 'pre-wrap' }));
}

/** The same width contract gates both the disclosure control and its measured body. */
export function conversationTextOverflow(text: string, ctx: MeasureCtx, width: number, size = 14): boolean {
  return !!text.trim() && conversationTextWidth(text, ctx, size) > Math.max(0, width);
}

export function narrationCanExpand(text: string, ctx: MeasureCtx): boolean {
  return narrationIsTruncated(text) || (!!text.trim() && narrationPreview(text, ctx).clipped);
}
