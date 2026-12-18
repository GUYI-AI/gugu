import { style } from '@vanilla-extract/css'
import { vars } from '@session-chat/styles/theme.css'

/** The frame around the edit summary. */
export const card = style({
  boxSizing: 'border-box',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: vars.border,
  borderRadius: vars.radiusXl,
  overflow: 'hidden',
  background: vars.bg,
  color: vars.fgBody,
  fontFamily: vars.fontSans
})
const row = {
  boxSizing: 'border-box',
  display: 'flex',
  alignItems: 'center',
  gap: '12px',
  width: '100%',
  padding: '0 12px',
  border: 0,
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  transition: 'background-color 150ms',
  selectors: {
    '&:hover': { background: vars.bgHover },
    '&:active': { background: vars.bgPress },
    '&:focus-visible:not([data-pointer-focus])': { outline: `2px solid ${vars.link}`, outlineOffset: '-2px' },
    '&:disabled': { cursor: 'default', background: 'transparent' }
  }
} as const
/** 「已编辑 3 个文件 +54 −19 ⌄」: the whole line opens and closes the list. */
export const head = style({ ...row, fontSize: vars.typeChromeFontSize, lineHeight: '20px', fontWeight: 500, color: vars.fg })
/** The head's words wrap where they must (measured), never hidden. */
export const headLabel = style({ flex: '0 1 auto', minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'normal' })
/** One file: the whole row is the button. Rows after the first (or after the head) get the output card's hairline. */
export const file = style({ ...row, containerType: 'inline-size', selectors: { ...row.selectors, '&[aria-disabled]': { cursor: 'default', background: 'transparent' }, [`& + &, ${head} + &`]: { borderTop: `1px solid ${vars.border}` } } })
export const stats = style({
  flex: '1 0 auto',
  fontSize: vars.typeChromeTinyFontSize,
  lineHeight: '18px',
  fontWeight: 400,
  whiteSpace: 'nowrap'
})
export const adds = style({ color: vars.diffAdded })
export const dels = style({ color: vars.diffDeleted })
/** The head's ⌄ turns over while the list is open. */
export const turn = style({ transition: 'transform 150ms', selectors: { '&[data-open]': { transform: 'rotate(180deg)' } } })

export const tile = style({
  flex: '0 0 auto',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '40px',
  height: '40px',
  borderRadius: vars.radiusMd,
});

export const text = style({
  flex: '1 1 auto',
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
});

const oneLine = {
  whiteSpace: 'pre-wrap',
  overflowWrap: 'normal',
} as const;

// #7333 文字两行(名字 14/20 + 说明 12/18 = 38)落在 72 的行里;名字是紧凑界面档,说明是标注档。

/** 「文档 · HTML」是标记不是正文:字阶的 caption 一档。 */
export const detail = style({
  ...oneLine,
  fontSize: vars.typeChromeTinyFontSize,
  lineHeight: '18px',
  color: vars.fgMuted,
});

/**
 * 名字一行:窄的时候省略**中间**、后缀留着(「codex-参考…截图.png」),一眼还认得出是什么文件。
 * 主干可缩、带省略号;后缀不缩。
 */
export const nameRow = style({
  display: 'block',
  minWidth: 0,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'normal',
  fontSize: vars.typeChromeFontSize,
  lineHeight: '20px',
  fontWeight: 500,
  color: vars.fg,
});

/**
 * 右边「侧边栏 ▾」:写明点整行时怎么打开,点它弹出全部打开方式(「Open in ▾」)。
 * 与会话页其它小按钮同一副样子:细边框、控件圆角、caption 之上一档的字。
 */
export const modeButton = style({
  flex: '0 0 auto',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '2px',
  height: '28px',
  padding: '0 6px 0 10px',
  '@container': {
    '(max-width: 260px)': { padding: '0 6px' },
  },
  border: `1px solid ${vars.border}`,
  borderRadius: vars.radiusMd,
  background: vars.bg,
  color: vars.fgBody,
  fontFamily: vars.fontSans,
  fontSize: vars.typeChromeFontSize,
  lineHeight: '20px',
  cursor: 'pointer',
  transition: 'background-color 150ms',
  selectors: {
    '&:hover': { background: vars.bg1 },
    '&:active': { background: vars.bgPress },
    '&:focus-visible:not([data-pointer-focus])': { outline: `2px solid ${vars.link}`, outlineOffset: '1px' },
  },
});

/** 没有 ▾ 的那颗(菜单只有一项时钮就是那一项):字左右对称;6px 的右边只在后面跟着 ▾ 时成立。窄版不变。 */
export const actionButton = style({
  padding: '0 10px',
  '@container': {
    '(max-width: 260px)': { padding: '0 6px' },
  },
});

/** 「侧边栏」那两个字:卡窄于 260px 时收起,只留 ▾(读屏仍有按钮自己的 aria-label)。 */
export const modeLabel = style({
  '@container': {
    '(max-width: 260px)': { display: 'none' },
  },
});

/** 行尾箭头:告诉人这一行能点;点它与点整行是同一件事。 */
export const chevron = style({
  flex: '0 0 auto',
  display: 'flex',
  color: vars.fgPassive,
});
