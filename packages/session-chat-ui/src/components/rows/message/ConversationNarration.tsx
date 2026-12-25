/** @jsxImportSource solid-js */
import { For, Show, createMemo } from 'solid-js';
import { ThemeContext } from '@session-chat/components/contexts/ThemeContext';
import { BlockStackView } from '@session-chat/components/primitives/BlockStackView';
import type { MeasureCtx, RenderCtx } from '@session-chat/core/define';
import { layoutBlockStack } from '@session-chat/core/layout/block-stack';
import { plainTextBlock } from '@session-chat/core/markdown/to-html';
import type { ChatMessage } from '@session-chat/model';
import { NARRATION_CODE_PAD_X, runLogType } from './conversation-body';
import * as styles from './conversation-narration.css';
import { PROCESS_TEXT_X, surfaceOf } from './conversation-body-theme';
import { conversationTextTheme, narrationCanExpand, narrationPreview } from './conversation-text-overflow';

export const conversationTextKey = (id: string) => `${id}:conversation-text`;

type TextType = { size: number; lineHeight: number; inset?: number };

/** The expanded text uses the existing block measure/render contract, at its row's type (14/20 unless given). */
function textLayout(item: ChatMessage, ctx: MeasureCtx, type?: TextType) {
  const theme = type ? conversationTextTheme(ctx, type.size, type.lineHeight) : conversationTextTheme(ctx);
  const layout = layoutBlockStack([plainTextBlock(`${item.id}:full-text`, item.text)], { ...ctx, theme, width: Math.max(1, ctx.width - (type?.inset ?? PROCESS_TEXT_X[surfaceOf(ctx)])) });
  return { theme, layout };
}

export function conversationTextBodyHeight(item: ChatMessage, ctx: MeasureCtx, canExpand = narrationCanExpand(item.text, ctx), type?: TextType, padBottom = 6): number {
  return canExpand && ctx.isCollapsed(conversationTextKey(item.id)) ? textLayout(item, ctx, type).layout.height + padBottom : 0;
}

export function conversationNarrationHeight(item: ChatMessage, ctx: MeasureCtx, canExpand = narrationCanExpand(item.text, ctx)): number {
  const type = runLogType(ctx.theme.layout?.phone);
  const bodyHeight = conversationTextBodyHeight(item, ctx, canExpand, type.narration, type.narrationPadY);
  return (bodyHeight || narrationPreview(item.text, ctx).lines.length * type.narration.lineHeight + type.narrationPadY) + type.narrationPadY;
}

export function ConversationTextBody(props: { data: ChatMessage; ctx: RenderCtx; canExpand?: boolean; type?: TextType; padBottom?: number }) {
  const full = createMemo(() => {
    const ctx = props.ctx.measureCtx?.();
    return ctx ? textLayout(props.data, ctx, props.type) : null;
  });
  const expanded = () => (props.canExpand ?? (!!props.ctx.measureCtx && narrationCanExpand(props.data.text, props.ctx.measureCtx())))
    && props.ctx.viewState.isCollapsed(conversationTextKey(props.data.id));
  return <Show when={expanded() && !!props.data.text.trim() && full()}>{value => <div class={styles.body} style={{ 'padding-bottom': props.padBottom === undefined ? undefined : `${props.padBottom}px`, 'padding-left': props.ctx.measureCtx ? `${props.type?.inset ?? PROCESS_TEXT_X[surfaceOf(props.ctx.measureCtx())]}px` : undefined }}>
    <ThemeContext.Provider value={() => value().theme}><BlockStackView node={value().layout} /></ThemeContext.Provider>
  </div>}</Show>;
}

export function ConversationNarration(props: { data: ChatMessage; ctx: RenderCtx }) {
  const canExpand = () => !!props.ctx.measureCtx && narrationCanExpand(props.data.text, props.ctx.measureCtx());
  const expanded = () => props.ctx.viewState.isCollapsed(conversationTextKey(props.data.id));
  const type = () => runLogType(props.ctx.measureCtx?.().theme.layout?.phone);
  const height = () => {
    const ctx = props.ctx.measureCtx?.();
    return ctx ? conversationNarrationHeight(props.data, ctx, canExpand()) : type().narration.lineHeight + 2 * type().narrationPadY;
  };
  const preview = createMemo(() => {
    const ctx = props.ctx.measureCtx?.();
    return ctx ? narrationPreview(props.data.text, ctx).lines : [];
  });
  return <div class={styles.root} classList={{ [styles.desktop]: !props.ctx.measureCtx?.().theme.layout?.phone }} data-conversation-narration={props.data.id}
    data-agent-conversation-message={!canExpand() || expanded() ? props.data.id : undefined}
    data-conversation-terminal-reason={props.data.conversationTerminalReason || undefined}
    style={{ height: `${height()}px`, 'font-size': `${type().narration.size}px`, 'line-height': `${type().narration.lineHeight}px` }}>
    <button type="button" class={styles.trigger}
      style={{ 'padding-left': canExpand() && expanded() ? undefined : `${props.ctx.measureCtx ? PROCESS_TEXT_X[surfaceOf(props.ctx.measureCtx())] : 16}px`, height: canExpand() && expanded() ? undefined : `${height()}px`, 'padding-top': `${type().narrationPadY}px`, 'padding-bottom': canExpand() && expanded() ? '0' : `${type().narrationPadY}px` }} classList={{ [styles.expandedTrigger]: canExpand() && expanded() }} data-collapse-id={canExpand() ? conversationTextKey(props.data.id) : undefined}
      data-collapse-anchor={props.data.id} aria-expanded={canExpand() ? expanded() : undefined} disabled={!canExpand()} title={expanded() ? undefined : props.data.text}
      on:click={event => {
        // A pointer release after selecting the full text is not a request to fold it. Keyboard activation still is.
        const selection = window.getSelection();
        if (expanded() && event.detail && selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) event.stopPropagation();
      }}>
      <Show when={canExpand() && expanded()} fallback={<For each={preview()}>{line => <span class={styles.line}>
        <For each={line}>{part => part.code
          ? <code class={styles.code} style={{ 'font-size': `${type().code}px`, padding: `0 ${NARRATION_CODE_PAD_X}px` }}>{part.text}</code> : part.text}</For>
      </span>}</For>}>
        <ConversationTextBody {...props} canExpand type={type().narration} padBottom={type().narrationPadY} />
      </Show>
    </button>
  </div>;
}
