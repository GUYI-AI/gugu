/**
 * copy-button.css.ts — styles for CopyButton.
 *
 * One marker class is exported so the reveal trigger is scoped to its own
 * context and cannot leak across nesting levels:
 *
 *   messageGroup — applied to the assistant message container; reveals the
 *                  inline footer copy button on hover.
 *
 * Scope guarantees:
 *   - Hovering the message body reveals only its own footer inline button.
 *   - Hover state is fully isolated between sibling messages.
 */

import { style } from '@vanilla-extract/css';
import { vars } from '@session-chat/styles/theme.css';

/** Apply to the assistant message container to enable inline-button group-hover. */
export const messageGroup = style({});

const buttonBase = style({
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  opacity: 0,
  transition: 'opacity 150ms ease',
  userSelect: 'none',
  color: vars.fgPassive,
  selectors: {
    '&:hover': { color: vars.fg },
    '&:focus-visible:not([data-pointer-focus])': { opacity: 1 },
  },
});

export const copyButtonInline = style([
  buttonBase,
  {
    gap: '4px',
    // #7333 母版字阶的标注档 12/18(消息末尾「复制 / 已复制」那行小字)。页脚行高是常量(footerH 24),
    // 按钮绝对贴在页脚里,18 的行高落在 24 里面,不会把消息末尾往下挤。
    fontSize: '12px',
    lineHeight: '18px',
    selectors: {
      [`${messageGroup}:hover &`]: { opacity: 1 },
    },
  },
]);
