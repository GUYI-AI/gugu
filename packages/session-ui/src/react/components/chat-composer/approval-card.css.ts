import { style } from '@vanilla-extract/css';
import { vars } from '@session-ui/theme/core/contract/contract.css';
import { tokenVars } from '@session-ui/theme/tokens.css';

// 圆角与输入卡片同一档,见 chat-composer.css.ts 的 @@@composer-card-radius:卡片占的就是输入框的位置。
export const card = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '0.5rem',
  borderRadius: tokenVars.radiusThread,
  border: `1px solid ${vars.border}`,
  padding: '0.75rem',
  backgroundColor: `var(--composer-bg, ${vars.surfaceBaseEmphasis})`,
  color: vars.foreground,
  fontSize: tokenVars.textSm,
  outline: 'none',
  selectors: {
    '&:focus-visible:not([data-pointer-focus])': { borderColor: vars.border1 },
  },
});

export const header = style({
  display: 'flex',
  alignItems: 'center',
  gap: '0.5rem',
  minWidth: 0,
});

export const headerIcon = style({
  flexShrink: 0,
  width: '0.875rem',
  height: '0.875rem',
  color: vars.foregroundMuted,
});

export const title = style({
  flex: 1,
  minWidth: 0,
  fontWeight: 500,
  display: '-webkit-box',
  overflow: 'hidden',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  lineHeight: 1.375,
});

export const counter = style({
  flexShrink: 0,
  color: vars.foregroundMuted,
  fontSize: tokenVars.textTiny,
});

export const body = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '0.375rem',
  minWidth: 0,
  maxHeight: '18rem',
  overflowY: 'auto',
});

export const description = style({
  margin: 0,
  color: vars.foregroundMuted,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
});

export const detailWrap = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '0.25rem',
  minWidth: 0,
});

export const detail = style({
  margin: 0,
  width: '100%',
  boxSizing: 'border-box',
  padding: '0.375rem 0.5rem',
  borderRadius: tokenVars.radiusMd,
  backgroundColor: vars.surfaceBase,
  fontFamily: tokenVars.fontMono,
  fontSize: tokenVars.textTiny,
  lineHeight: 1.5,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
});

export const detailOpen = style({
  display: 'block',
  overflow: 'visible',
});

export const detailToggle = style({
  fontSize: tokenVars.textTiny,
});

export const footer = style({
  display: 'flex',
  alignItems: 'flex-end',
  gap: '0.5rem',
  minWidth: 0,
});

export const footerMobile = style({
  flexDirection: 'column',
  alignItems: 'stretch',
});

export const note = style({
  flex: 1,
  minWidth: 0,
  resize: 'none',
  border: 'none',
  outline: 'none',
  background: 'transparent',
  color: vars.foreground,
  font: 'inherit',
  lineHeight: 1.5,
  padding: '0.25rem 0',
  fieldSizing: 'content',
  maxHeight: '6rem',
  selectors: {
    '&::placeholder': { color: vars.foregroundPassive },
  },
} as Parameters<typeof style>[0]);

export const actions = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: '0.375rem',
  flexShrink: 0,
  marginLeft: 'auto',
});

export const actionsMobile = style({
  flexDirection: 'column',
  alignItems: 'stretch',
  marginLeft: 0,
});

export const mobileOption = style({
  width: '100%',
  justifyContent: 'center',
});

export const mobileStop = style({
  alignSelf: 'center',
  color: vars.foregroundMuted,
});

export const enterHint = style({
  marginLeft: '0.375rem',
  fontFamily: 'inherit',
  fontSize: tokenVars.textTiny,
  opacity: 0.7,
});
