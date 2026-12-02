/** @jsxImportSource solid-js */
/**
 * box — small combinator algebra for collocating measurement and rendering.
 *
 * Each `Box` encapsulates three concerns that must stay in sync:
 *   `measure(ctx)`  — exact height in px (matches rendered offsetHeight exactly)
 *   `estimate(ctx)` — cheap O(1) height approximation for off-screen units
 *   `View`          — Solid component that renders at exactly measure() px
 *
 * `withWidth` and `withWidthCtx` carry the same width through measurement and rendering.
 *
 * Closure-based Views
 * ───────────────────
 * Box `View` components are closure-based — each box carries its own `View`
 * function rather than a slot name. This deliberately avoids the "slot
 * indirection" that was removed in the earlier engine simplification
 * (see core/compose.ts header).
 */

import { BlockStackView } from '@session-chat/components/primitives/BlockStackView';
import { proseLinesHeight } from '@session-chat/components/rows/markdown/html/layout';
import type { StackLayout } from '@session-chat/core/compose';
import type { MeasureCtx, Measured, RenderCtx } from '@session-chat/core/define';
import type { Block } from '@session-chat/core/markdown/document';
import { Show } from 'solid-js';
import type { Component } from 'solid-js';
import { layoutBlockStack, type BlockStackOpts } from './block-stack';

// ── Box ──────────────────────────────────────────────────────────────────────

/**
 * A collocated measurement + render unit.
 *
 * The `View` component renders at exactly `measure(ctx)` px for the same ctx.
 * Box instances are typically created once per def or once per unit in the
 * `measure`/`Render` implementations of each `UnitDef`.
 */
export type Box = {
  measure(ctx: MeasureCtx): number;
  estimate(ctx: MeasureCtx): number;
  View: Component<{ ctx: RenderCtx }>;
};

// ── Context helpers ───────────────────────────────────────────────────────────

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

// ── Leaf primitives ───────────────────────────────────────────────────────────

/**
 * A prose text content box.
 *
 * `blocks` is the pre-parsed block array (typically from `caches.parseBlocks`).
 * `opts` accepts `padY` and `isCollapsed` from `BlockStackOpts`. Inter-block
 * gaps are resolved automatically from each block def's declared margins.
 *
 * `measure` calls `layoutBlockStack` and returns the stack height.
 * `View`    calls `layoutBlockStack` inside a SolidJS memo (reusing the
 *           `measureBlockCached` WeakMap cache, so the second call is free)
 *           and renders through `BlockStackView`.
 */
export function text(blocks: Block[], opts?: BlockStackOpts): Box {
  return {
    measure(ctx) {
      return layoutBlockStack(blocks, ctx, opts).height;
    },
    estimate(ctx) {
      const totalChars = blocks.reduce(
        (sum, b) => sum + ('text' in b && b.text ? (b.text as string).length : 40),
        0
      );
      const lines = Math.max(1, Math.ceil(totalChars / 60));
      return proseLinesHeight(lines, ctx.theme);
    },
    View(props) {
      const node = (): Measured<StackLayout> | null => {
        const mc = props.ctx.measureCtx?.();
        if (!mc) return null;
        return layoutBlockStack(blocks, mc, opts);
      };
      return <Show when={node()}>{(s) => <BlockStackView node={s()} />}</Show>;
    },
  };
}

// ── Chrome wrapper ────────────────────────────────────────────────────────────

// ── Clamp wrapper ─────────────────────────────────────────────────────────────

// ── Stack combinator ──────────────────────────────────────────────────────────

// ── Pipe ──────────────────────────────────────────────────────────────────────
