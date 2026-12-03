// Keep measurement and rendering on the same width when wrappers inset children.
import type { MeasureCtx, RenderCtx } from '@session-chat/core/define';

/**
 * Return a new MeasureCtx with `width` overridden.
 * Used by chrome and other wrappers to thread narrowed width to children.
 */
export function withWidth(ctx: MeasureCtx, w: number): MeasureCtx {
  return { ...ctx, width: Math.max(0, w) };
}

/**
 * Return a new RenderCtx whose `measureCtx()` returns a MeasureCtx with
 * the given width. Used by chrome's View to pass the inset width down.
 */
export function withWidthCtx(ctx: RenderCtx, w: number): RenderCtx {
  return {
    ...ctx,
    measureCtx: ctx.measureCtx ? () => withWidth(ctx.measureCtx!(), w) : undefined,
  };
}
