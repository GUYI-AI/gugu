import { fallbackVar, globalStyle, style } from '@vanilla-extract/css';
import { recipe } from '@vanilla-extract/recipes';
import { vars } from '@session-ui/theme/core/contract/contract.css';
import { tokenVars } from '@session-ui/theme/tokens.css';
import * as menu from '@session-ui/styles/recipes/menu.css';
import { durFast, durMed, easeStandard } from '@session-ui/styles/effects/animations.css';

export const composerRoot = style({
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  containerType: 'inline-size',
  // @@@composer-layout-containment - on WebView < 105 (no container-type) the phone dock's full-height backdrop
  // (phone-look.css, composer-bar::before) is scrollable overflow, and focusing the editor scrolled the whole dock up.
  // Chrome 105, which introduced container-type, also applied layout containment with it, which kept that backdrop
  // ink overflow; give exactly those older engines that containment. Newer engines dropped it from container-type, and
  // a stacking context here would put the composer over the jump-to-latest button. releasePhoneEditorContainingBlocks
  // lifts it while the editor is expanded.
  '@supports': { 'not (container-type: inline-size)': { contain: 'layout' } },
});

/**
 * @@@composer-card-radius — 输入卡片的圆角是 `tokenVars.radiusThread`(16px),**顶上接出来的
 * 每一条 band 都必须写同一个 token**(notice / permission / queued-prompts):不一致的话
 * 接缝处会露出一级台阶。
 *
 * 为什么不抽成共享常量(第一版就是那么写的,实测退回来了):`vanilla-extract-visual-guard`
 * 是**源码文本层**的尺子,只认 `tokenVars.X` 这种按名字判得出的取值。换成跨文件别名之后,
 * 那几处圆角全部落进「未判定」—— 守卫不是变红,是**看不见了**。
 *
 * ⚠️ 这一档超过本包基准圆角(radiusMd),在 design.md 的 shape 表里有自己的名字:
 * `--radius-thread`,语义是「主输入入口」(#7333 视觉规范:24px)。原来它叫 radius2xl(20px),
 * 改名之后它不再是特例,而是表里的一档。
 * ⚠️ 它**推翻了**同文件里那条「卡片与自己弹出的浮层同圆角」的旧判断:模板本身就是卡比浮层圆
 * (bar 24 / menu 16),圆角在这里表达的是"这是最外层的那张纸",不是"同一族控件"。浮层不动。
 */

export const noticeBand = recipe({
  base: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '0.5rem',
    // 与卡片同圆角:band 是卡片顶上接出来的一段,两者圆角不一致时接缝处会露出台阶。
    borderRadius: `${tokenVars.radiusThread} ${tokenVars.radiusThread} 0 0`,
    border: '1px solid',
    borderBottomWidth: 0,
    paddingLeft: '0.75rem',
    paddingRight: '0.75rem',
    paddingTop: '0.5rem',
    paddingBottom: '0.5rem',
    fontSize: tokenVars.textSm,
  },
  variants: {
    variant: {
      error: {
        backgroundColor: vars.surfaceDestructive,
        borderColor: vars.surfaceDestructiveBorder,
        color: vars.surfaceDestructiveForeground,
      },
      warning: {
        backgroundColor: vars.surfaceWarning,
        borderColor: vars.surfaceWarningBorder,
        color: vars.surfaceWarningForeground,
      },
      info: {
        backgroundColor: vars.surfaceInfo,
        borderColor: vars.surfaceInfoBorder,
        color: vars.surfaceInfoForeground,
      },
    },
  },
  defaultVariants: { variant: 'info' },
});

export const noticeBandBody = style({ flex: 1 });

export const noticeBandHeader = style({
  display: 'flex',
  alignItems: 'center',
  gap: '0.375rem',
});

export const noticeBandTitle = style({
  // 带正文与标题同为 13px —— 原来是 13/12,一个像素分不出主次,只是看着糊。
  // 层级改由字重承担。
  fontSize: fallbackVar(tokenVars.textSm, '13px'),
  fontWeight: tokenVars.fontWeightSemibold,
  lineHeight: 1.375,
});

export const noticeBandMessage = style({ lineHeight: 1.375 });

export const noticeBandMessageIndented = style({
  marginTop: '0.25rem',
  opacity: 0.8,
});

export const noticeDismiss = style({
  marginLeft: '0.25rem',
  flexShrink: 0,
  opacity: 0.7,
  transition: `opacity ${durFast}`,
  selectors: {
    '&:hover': { opacity: 1 },
  },
});

export const noticeAnimWrapper = style({
  display: 'grid',
  transition: `transform ${durMed} ${easeStandard}, opacity ${durMed} ${easeStandard}`,
  '@media': {
    '(prefers-reduced-motion: reduce)': {
      transition: 'none',
    },
  },
});

export const noticeAnimVisible = style({ gridTemplateRows: '1fr', opacity: 1, transform: 'none' });
export const noticeAnimHidden = style({ gridTemplateRows: '0fr', opacity: 0, transform: 'translateY(4px)' });

export const noticeOverflowClip = style({ overflow: 'hidden' });

// ── Composer shell ────────────────────────────────────────────────────────────

/**
 * @@@no card shadow (2026-09-22,按 design.md 统一)
 *
 * 这里原来有一个 `CARD_SHADOW = '0 1px 3px rgba(0,0,0,.1), 0 1px 2px -1px rgba(0,0,0,.1)'`
 * ——「`shadow-sm` 的两层，一字不差」。两条 design.md 同时判它出局：
 *   · 「**Shadows are zeroed globally. Only a floating surface may lift.**」
 *     composer 是**钉在版面上的一张纸**，不是浮层：它不浮起来，也不会盖住别的东西。
 *   · 「A hairline is `border-foreground/10`. **Do not stack a border, a ring, and a shadow
 *     on one edge.**」静止态它已经是 1px border + 两层投影；拖文件进来时再加一道
 *     `0 0 0 1px` 的环，同一条边上三者齐全。
 *
 * 层级没有因此变平 —— 它本来就不是投影在撑：卡片有 `vars.surfaceBaseEmphasis` 这一阶实底
 * 顶着（原注释自己写的这句话，现在它是唯一的那一格）。拖拽态也不靠环表达，靠的是同一处
 * 早就存在的底色变化（下面 `dragActive` 里那条 `color-mix`）。
 */
export const composerShell = recipe({
  base: {
    // Host-overridable via `--composer-bg`; defaults to the elevated surface.
    backgroundColor: `var(--composer-bg, ${vars.surfaceBaseEmphasis})`,
    display: 'flex',
    flexDirection: 'column',
    gap: 0,
    border: `1px solid ${vars.border}`,
    transition: `border-color ${durFast}`,
    selectors: {
      '&:hover': { borderColor: vars.border1 },
      '&:focus-within': {
        borderColor: vars.border1,
      },
    },
  },
  variants: {
    // 圆角见文件头 @@@composer-card-radius。
    hasBand: {
      true: { borderRadius: `0 0 ${tokenVars.radiusThread} ${tokenVars.radiusThread}` },
      false: { borderRadius: tokenVars.radiusThread },
    },
    dragActive: {
      true: {
        borderColor: vars.border1,
        // ❌ 这里原来还加一道 `0 0 0 1px` 的高亮环(叠在基础投影上)。2026-09-22 连同投影一起撤:
        // 见 @@@no card shadow —— 一条边上不叠 border + ring + shadow。拖拽态由描边提亮
        // (borderColor)与整卡淡蓝(下面那条 color-mix)两件事表达,已经够读出来了。
        // 上游 `ComposerBar[data-drag-active]` 的 bg-blue-500/4%:文件悬停在卡片上时整卡淡蓝。
        backgroundColor: `color-mix(in srgb, ${vars.foregroundInfo} 5%, var(--composer-bg, ${vars.surfaceBaseEmphasis}))`,
      },
      false: {},
    },
    // 这一框是一件事(gugu-dev#181「输入框」):新任务整张变橙 —— 描边换色,外面一圈同色的浅环。
    // 悬停 / 聚焦也留在这个色上(base 里那两条会把描边换回灰)。
    tone: {
      task: {
        borderColor: `color-mix(in srgb, ${vars.foregroundConflict} 35%, ${vars.border})`,
        boxShadow: `0 0 0 3px color-mix(in srgb, ${vars.foregroundConflict} 10%, transparent)`,
        selectors: {
          '&:hover, &:focus-within': { borderColor: `color-mix(in srgb, ${vars.foregroundConflict} 45%, ${vars.border})` },
        },
      },
    },
  },
  defaultVariants: { hasBand: false, dragActive: false },
});

/** 输入行最前面那枚标签(`leading`):和第一行字同高、居中,后面是编辑器本体(照旧长满,点空白就进输入)。 */
export const editorLeadRow = style({
  display: 'flex',
  gap: '0.5rem',
  flexGrow: 1,
  flexShrink: 0,
  minWidth: 0,
});

export const editorLead = style({
  display: 'flex',
  alignItems: 'center',
  flex: 'none',
  alignSelf: 'flex-start',
  height: tokenVars.textTitleLineHeight,
});

export const editorLeadBody = style({
  display: 'flex',
  flexDirection: 'column',
  flexGrow: 1,
  minWidth: 0,
});

// ── Attachments ───────────────────────────────────────────────────────────────
//
// chip 解剖照 assistant-ui `elements-composer` 的 `ComposerAttachmentChip` 逐值转写
// (#5269;上游源:r.assistant-ui.com/elements-composer.json)。几何一个不改,只把颜色换成
// 本仓 token:field → surfaceBaseSelected、bg-background → surfaceBase、foreground/45 →
// foregroundMuted、foreground/40 → foregroundPassive、red → foregroundError、
// emerald → foregroundSuccess、blue → foregroundInfo。
//
// 上游 `[data-slot=composer-attachment]` 是 `data-state` 驱动的:uploading 转圈 + 底边进度条,
// done 有 onRemove 显 ×、没有显 ✓,error 只把 meta 变红。

export const attachmentStrip = style({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '0.5rem',
  paddingLeft: '0.75rem',
  paddingRight: '0.75rem',
  paddingTop: '0.75rem',
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: {
      display: 'grid',
      gridTemplateColumns: 'repeat(5, minmax(0, 3.5rem))',
      gap: '0.5rem',
      boxSizing: 'border-box',
      paddingTop: '0.5rem',
      paddingBottom: '0.25rem',
      minWidth: 0,
    },
  },
});

// 整块 chip 是预览的触发器(#5269)——`data-viewable` 决定它长得像不像可点的东西。上游 runtime
// 车道的 tile 用 `cursor-zoom-in` + `active:scale-[0.96]` + focus 环,这里照搬,只把「放大镜」
// 留给真的能放大的那一种:图片 zoom-in,文本是打开一份内容 ⇒ pointer。
export const attachmentChip = style({
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  gap: '0.625rem',
  overflow: 'hidden',
  // Every desktop chip is the same card, a third of a full-width row and half of a narrow one, whatever its name or state;
  // mobile uses five small square columns.
  flexShrink: 0,
  boxSizing: 'border-box',
  width: 'max(min(15rem, calc((100cqi - 2.625rem) / 3)), min(13.5rem, calc((100cqi - 2.125rem) / 2)))',
  minHeight: '3.25rem',
  // 上游是 14px。14 不在 design.md 的 shape 表上(表是 0/6/6/8/10/12/16/9999),
  // chip 是压出来的控件 ⇒ 落到 `radiusMd`(= --radius-control,8px)。
  borderRadius: tokenVars.radiusMd,
  paddingTop: '0.375rem',
  paddingBottom: '0.375rem',
  paddingLeft: '0.5rem',
  paddingRight: '0.5rem',
  backgroundColor: vars.surfaceBaseSelected,
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: {
      width: '100%', minWidth: 0, minHeight: 0, aspectRatio: '1', padding: 0,
    },
    '&[data-viewable]': {
      cursor: 'pointer',
      outline: 'none',
      transition: `transform ${durFast} ${easeStandard}`,
    },
    "&[data-viewable='image']": { cursor: 'zoom-in' },
    '&[data-viewable]:hover': { backgroundColor: vars.surfaceBaseHover },
    '&[data-viewable]:active': { transform: 'scale(0.96)' },
    '&[data-viewable]:focus-visible:not([data-pointer-focus])': { boxShadow: `0 0 0 1px ${vars.border1}` },
  },
});

// 32px 图标格。图片型附件用缩略图填格(上游 runtime 车道的 `unstable_Thumb` 语义),
// 其余按 kind 取 image / text / archive 线图。点开预览是**整块 chip** 的事,不是这一格的。
export const attachmentIconCell = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  width: '2rem',
  height: '2rem',
  padding: 0,
  // chip 从 14px 落到 8px 之后,格子跟着降一档(上游是 chip 14 / 格 10 的嵌套关系),
  // 否则内外同圆角,嵌套关系就没了。
  borderRadius: tokenVars.radiusSm,
  overflow: 'hidden',
  color: vars.foregroundMuted,
  backgroundColor: vars.surfaceBase,
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: { width: '100%', height: '100%' },
  },
});

export const attachmentIcon = style({
  width: '1rem',
  height: '1rem',
});

export const attachmentThumbImg = style({
  width: '2rem',
  height: '2rem',
  objectFit: 'cover',
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: { width: '100%', height: '100%' },
  },
});

export const attachmentLabel = style({
  display: 'flex',
  flexDirection: 'column',
  flexGrow: 1,
  minWidth: 0,
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: { display: 'none' },
  },
});

export const attachmentName = style({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  // 上游是 12px;本仓字阶只有 11/13/15/17/20(check-ui-visual-spec 闸),名字取 13、meta 取 11。
  fontSize: tokenVars.textSm,
  fontWeight: 500,
  lineHeight: 1.5,
  color: vars.foreground,
});

export const attachmentMeta = recipe({
  base: {
    fontSize: tokenVars.textTiny,
    lineHeight: 1.5,
    display: 'flex',
    whiteSpace: 'pre',
    color: vars.foregroundMuted,
  },
  variants: {
    error: {
      // 语义 token 在 embedded 入口(theme.css)下有值;主 app 树 / 浏览器测试装置没加载 theme.css,
      // 那里退到 noticeBand 同款的 destructive 前景,别让红字静默变白。
      true: {
        color: fallbackVar(vars.foregroundError, vars.surfaceDestructiveForeground),
      },
      false: {},
    },
  },
  defaultVariants: { error: false },
});

/** The size or the state; it is cut before what can be pressed beside it. */
export const attachmentMetaText = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  selectors: { [`${composerRoot}:not([data-mobile], [data-phone-shell] *) ${attachmentChip}:is(:hover, :focus-within) &:has(+ button[aria-pressed='false']:not(:disabled))`]: { display: 'none' } },
});

// 失败原因后面那段「重试」:句子里的一段强调色文字(与会话里状态行的「重新连接」同一个样子),❌ 另起一颗按钮。
export const attachmentRetry = style({
  flexShrink: 0,
  padding: 0,
  border: 'none',
  background: 'none',
  font: 'inherit',
  color: vars.link,
  cursor: 'pointer',
  textDecoration: 'underline',
  textUnderlineOffset: '2px',
  selectors: {
    '&:focus-visible:not([data-pointer-focus])': { outline: `1px solid ${vars.border1}`, outlineOffset: '1px' },
    '&:disabled': { opacity: 0.5, cursor: 'default' },
  },
});

// Off, the toggle is an action: it takes the size's place while the chip is pointed at or holds focus, so it always fits.
// On, it is a fact about the file and stays beside the size, in ink with a lock.
export const attachmentReadOnly = style({
  display: 'inline-flex',
  alignItems: 'center',
  flexShrink: 0,
  gap: '0.25rem',
  padding: 0,
  border: 'none',
  background: 'none',
  font: 'inherit',
  color: vars.foreground,
  cursor: 'pointer',
  selectors: {
    "&[aria-pressed='false']": { position: 'absolute', opacity: 0, textDecoration: 'underline', textUnderlineOffset: '2px' },
    [`${attachmentChip}:is(:hover, :focus-within) &[aria-pressed='false']:not(:disabled)`]: { position: 'static', opacity: 1 },
    // A phone has nothing to point with, and never offered it there.
    [`${composerRoot}[data-mobile] &[aria-pressed='false'], [data-phone-shell] &[aria-pressed='false']`]: { display: 'none' },
    '&:focus-visible:not([data-pointer-focus])': { outline: `1px solid ${vars.border1}`, outlineOffset: '1px' },
    '&:disabled': { cursor: 'default' },
  },
});
export const attachmentReadOnlyIcon = style({ width: '0.75rem', height: '0.75rem' });

export const attachmentTrailing = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  flexShrink: 0,
  width: '1.5rem',
  marginLeft: '-0.25rem',
  selectors: {
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: {
      position: 'absolute', top: '0.125rem', right: '0.125rem', width: '1.25rem', marginLeft: 0,
      borderRadius: '9999px', backgroundColor: vars.surfaceBase,
    },
  },
});

export const attachmentCheck = style({
  width: '0.875rem',
  height: '0.875rem',
  color: fallbackVar(vars.foregroundSuccess, vars.foregroundMuted),
});

// 圆形、透明底、hover 起 6% 墨、按下缩 0.96。24px,可点的范围再放到 chip 的右缘和上下缘:点偏一点不会变成打开预览。
export const attachmentRemove = style({
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '1.5rem',
  height: '1.5rem',
  padding: 0,
  borderRadius: '9999px',
  color: vars.foregroundMuted,
  outline: 'none',
  transition: `background-color ${durFast}, color ${durFast}, scale ${durFast}`,
  selectors: {
    '&::after': { content: '""', position: 'absolute', inset: '-0.75rem -0.5rem -0.75rem -0.25rem' },
    [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: { width: '1.25rem', height: '1.25rem' },
    [`${composerRoot}[data-mobile] &::after, [data-phone-shell] &::after`]: { content: 'none' },
    '&:hover': { backgroundColor: vars.surfaceHover, color: vars.foreground },
    '&:active': { scale: '0.96' },
    '&:focus-visible:not([data-pointer-focus])': { boxShadow: `0 0 0 1px ${vars.border1}` },
  },
  '@media': {
    '(prefers-reduced-motion: reduce)': { transition: 'none' },
  },
});

export const attachmentRemoveIcon = style({
  width: '0.875rem',
  height: '0.875rem',
  selectors: { [`${composerRoot}[data-mobile] &, [data-phone-shell] &`]: { width: '0.75rem', height: '0.75rem' } },
});

// 底边进度条:只在 uploading 时挂载;done 直接卸掉,不停在 100% 上。
export const attachmentProgress = style({
  position: 'absolute',
  left: 0,
  right: 0,
  bottom: 0,
  height: '2px',
  backgroundColor: vars.foregroundInfo,
  opacity: 0.7,
  transition: `width 300ms ${easeStandard}`,
});

// ── Editor area ───────────────────────────────────────────────────────────────

// paddingBottom 撑开的是「输入行 ↔ 底排」之间那段留白 —— 卡片总高对不上 Codex,差的几乎全在
// 这一段:Codex 是 27.5px,原来只有 18px。卡片被压矮三分之一,底排就贴到了文字上,整块看着挤。
// (量法:在 Codex 原分辨率截图上扫墨迹行,再按两边托盘宽度之比归一。)
export const editorArea = style({
  // @@@composer-click-target — 这块**整体**是输入区,不是「一行文字 + 一片死白」。
  //
  // owner 2026-09-09 圈的就是这个:min-height 把卡片撑到 66px,可编辑元素却只有一行(21px),
  // 剩下的 45px 加上四边内距全是死区 —— 点下去什么也不发生,得瞄准那一行才进得了输入。
  // 一个「看着是输入框、点了没反应」的区域比没有这块留白更糟。
  //
  // 两段合起来才补全:① 这里 flex 列 + 里面编辑器 flex-grow(prompt-editor.css.ts),
  // 让可编辑元素**长满内容盒**,点空白落在 ProseMirror 上、光标按原生规则就近落位;
  // ② 四边内距落不到编辑器身上,由 index.tsx 那个 onMouseDown 兜底聚焦。
  // cursor 一并跟上:整块读作可输入,鼠标就得是 I 字梁,❌ 别只让那一行是。
  display: 'flex',
  flexDirection: 'column',
  cursor: 'text',
  // @@@composer-input-min-height — 空 composer 也得有厚度。
  //
  // owner 2026-09-07 圈的是同一张卡:「不贴底啊,大片空白,框显得很宽,像个大嘴巴」。
  // 真机量过:卡片 766×92,**宽高比 8.33** —— 一条横躺的缝。人对"输入区"的预期是一块地方,
  // 不是一条线;而这张卡在宽屏(xl 起 max-w-3xl)只会更扁。
  //
  // 44px 是 assistant-ui composer 给输入本体的 `min-h-11`。加上本仓上下内距(12+20)= 76,
  // 卡片落在 ~116 高、宽高比 6.6(672 宽时 ~5.8)——**下限**而已,打字长了照常长高到 200 封顶。
  //
  // ❌ 别改成垂直居中:这是会长高的编辑器,居中在第二行出现之后就不成立;文字顶对齐、
  //    下面留出的空是「还能接着写」的余量,与模板同义。
  // ❌ 也别靠加 padding 补:padding 会把长文本的可视区一起顶掉,min-height 只在空的时候起作用。
  //
  // ⚠️ 这个数是**含内距**的(border-box),所以不是 44 而是 44 + 12 + 20 = 76px。
  //    写 44 的话它比现状(52)还小 —— 一条不起作用的声明,静默无效。
  //
  // ⚠️ 这个数是**含内距**的(border-box):一行文字(行高 24)+ 上下内距(14+8) = 46px —— 再低就是文字自己撑着,写了不起作用。
  // Phones keep the compact one-line editor; desktop restores its earlier empty height below.
  minHeight: '2.875rem',
  selectors: {
    [`${composerRoot}:not([data-mobile]):not([data-phone-shell] *) &`]: {
      // Restore the desktop editor's previous empty height; phones keep one line.
      minHeight: 'var(--desktop-editor-min-height, calc(2.875rem + var(--spacing-xl)))',
      // Twelve lines on a tall window, seven on a low one, so a long draft can be read over while it is written.
      maxHeight: 'max(200px, min(40dvh, 20rem))',
    },
  },
  maxHeight: '200px',
  overflowY: 'auto',
  // 内距照 assistant-ui composer:那张卡是「外沿 10px + 输入自己再缩 12px」= 文字左缘 22px,
  // 底排按钮左缘 10px。两个数不相等是上游有意的 —— 按钮是方的、有自己的点击区,文字没有。
  paddingLeft: '1.375rem',
  paddingRight: '1.375rem',
  paddingTop: '0.875rem',
  paddingBottom: '0.5rem',
});

// ── Toolbar ───────────────────────────────────────────────────────────────────

export const toolbar = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 0,
  paddingLeft: '0.625rem',
  paddingRight: '0.625rem',
  // 上边距归 0:编辑区的 paddingBottom 已经是两者之间的那道缝(模板的 gap-2)。
  paddingTop: 0,
  // 底排到卡片下沿 = 卡片外沿 10px,与左右外沿同一个数(模板 p-2.5 四边等距)。
  paddingBottom: '0.625rem',
  // ❌ 不换行。换行的代价 owner 2026-09-05 圈过三条:卡片跟着某个标签的长度长高;
  // 左右两组各占一行、每行只用掉三分之二宽度;发送键离开右下角那个固定位置。
  // 放不下改由**渐进披露**承担(见 use-toolbar-disclosure.ts):先把有图标的标签收成图标,
  // 最后才让模型名用省略号收尾。
  flexWrap: 'nowrap',
});

const toolbarActions = style({
  display: 'flex',
  alignItems: 'center',
  gap: 0,
  selectors: {
    [`${composerRoot}:not([data-phone-capsule], [data-phone-shell] *) &`]: { gap: '2px' },
  },
});

// 左边是附件 · 权限 · toolbarExtra。
//
// ⚠️ 这里原来写 `flexShrink: 0`,理由是「全是短标签」—— **那个前提不成立**:`toolbarExtra` 里
// 装着 harness / platform 那两句提示,是长度不可控的外部串(主进程原样转达的失败原因、
// 厂商登录方式名),自带 `max-w-[22rem]`。一个宽 22rem 又不肯让位的左组,会把右边的
// [引擎 | 模型 | 发送] 一路顶出卡片 —— owner 2026-08-26 实测:切到 Qwen / Kimi / Qoder
// 都是这个形状,「模型 Defaul…」被窗口右沿切掉。
//
// ⇒ 左组可收缩,但**只有文字提示让位**:`role="status"` 之外的都是图标或短标签控件,
//   压扁它们等于把可点区域挤没。提示自己有 truncate,收缩时以省略号收尾,全文在 title 里。
export const toolbarLeft = style([toolbarActions, {
  minWidth: 0,
  flexShrink: 1,
}]);
// ⚠️ 只能用 globalStyle:vanilla-extract 的 `selectors` 要求 `&` 就是被选中的那个元素,
//    `'& > *'` 选的是子元素,构建期直接判非法。
globalStyle(`${toolbarLeft} > *:not([role="status"])`, {
  flexShrink: 0,
});
// 变长的是模型名(harness + 模型 + 强度都在这边),所以让位的应该是右边:
// minWidth:0 + 可收缩,里层 trigger 自己 ellipsis 截断,不会把发送键挤出卡片。
export const toolbarRight = style([toolbarActions, {
  // 在最后一档之前**不让位**:让位就没有溢出信号,阶梯走不起来(见文件末尾)。
  // 到了最后一档才开可压缩,由模型名的 ellipsis 收尾。
  flexShrink: 0,
}]);

/**
 * 权限那颗要跟 `agentTrigger` 长成同一族(同高、同圆、同内距、同色阶)。
 *
 * `&&` 是为了压过 ComboboxPopover 自带的 `trigger` —— 两者都是单类,谁赢取决于 VE 的输出
 * 顺序,那是随 import 顺序漂的。翻倍选择器把它钉死。❌ 别改 combobox 的 `trigger`:
 * 那一份管着全 app 9 个下拉,底排的形状不该外溢出去。
 */
export const permissionModeTrigger = style({
  // A finger leaves :hover behind on what it tapped: only a pointer that can hover gets this.
  '@media': { '(hover: hover)': { selectors: { '&&:hover': { color: vars.foreground } } } },
  selectors: {
    '&&': {
      height: '2rem',
      // 形见 agentTrigger 抬头的 @@@bottom-row-shape。
      borderRadius: tokenVars.radiusMd,
      paddingLeft: '0.75rem',
      paddingRight: '0.75rem',
      color: vars.foregroundMuted,
      transition: `color ${durFast}, background-color ${durFast}`,
    },
    '&&[data-popup-open]': { color: vars.foreground },
  },
});

// 颜色继承触发器(见 agentTrigger 抬头的三档),只有"会造成破坏"的那一档自己染色 ——
// ❌ 别在这里写 `vars.foreground`:那正是从前让整排跟正文一样黑的那一手。
export const permissionModeContent = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.375rem',
  color: 'inherit',
  fontSize: tokenVars.textSm,
  lineHeight: 1.25,
});

// ❌ 这里原来有个 `permissionModeContentSelected`(选中时给正文色),已撤:
// 底排整排退成次级灰之后,唯独"已选中"那颗变黑,它就成了整排最跳的东西 ——
// 而它并不比旁边的模型名更该被先读到。选中与否由触发器的填充表达,不由字色。

/**
 * 完全访问档:整排压灰之后,这抹橙是**整张卡里唯一的彩色**,颜色单独就够当记号了。
 * `&&` 压过 permissionModeContent 的 `color: inherit`。
 */
export const permissionModeContentDestructive = style({
  selectors: { '&&': { color: vars.foregroundWarning } },
});

// The permission list's rows are the menu's rows (@@@one-menu-look, @@@composer-panel-row).

// @@@task-fusion (#2802) — agent 行的动作(目前只有「安装」)。
// 静息 opacity: 0 —— 32 个没装的 agent 各挂一枚同样的标签是噪声不是信号(owner 判过一次
// 「设计不行」)。指到哪行才把动作显出来;正在安装的那行(data-busy)则一直显示,因为那是
// 一个真在发生、需要被看见的瞬时状态,不是常驻装饰。
export const agentRowAction = style({
  flexShrink: 0,
  marginLeft: 'auto',
  paddingLeft: '0.5rem',
  color: 'var(--menu-icon)',
  fontSize: 'var(--font-caption)',
  whiteSpace: 'nowrap',
  opacity: 0,
  transition: 'opacity var(--dur-fast) ease',
  selectors: {
    '[data-highlighted] &': { opacity: 1 },
    '&[data-busy]': { opacity: 1 },
  },
})

/**
 * 名字后面的发布阶段标(目前只有「Beta」,#6335)。与宿主 renderer 的 `Badge variant="outline"` 同一套口径:
 * 墨色描边、不上色(ui-visual-spec ② Chrome is ink —— 彩色类别徽标是 design.md Reject 列表点名的)、
 * `radiusSm`(6px,半径表里徽标那一档,❌ 不是胶囊)、`textTiny`(11px,字阶最小一档)。
 * ⚠️ 与 `agentRowAction` 不同,它**常驻** —— 它说的是「这一家是什么」,不是「指到这行能做什么」。
 */
export const agentRowBadge = style({
  flexShrink: 0,
  marginLeft: '0.375rem',
  paddingLeft: '0.25rem',
  paddingRight: '0.25rem',
  border: `1px solid ${vars.border}`,
  borderRadius: tokenVars.radiusSm,
  color: vars.foregroundMuted,
  fontSize: fallbackVar(tokenVars.textTiny, '11px'),
  lineHeight: fallbackVar(tokenVars.textTinyLineHeight, '1rem'),
  fontWeight: 500,
  whiteSpace: 'nowrap',
});

// ── Agent trigger ─────────────────────────────────────────────────────────────

export const agentTrigger = style({
  display: 'flex',
  // ⚠️ 这里**故意不写** `minWidth: 0`。写了它就常开可压缩,行于是永远塞得下,
  // `scrollWidth > clientWidth` 这个信号永远不出现 —— 阶梯一档都不会走,
  // 模型名会抢在「收标签」之前先被压成省略号(2026-09-05 实测:档位恒为 0)。
  // 可压缩只在最后一档打开,见本文件末尾的 @@@composer-toolbar-disclosure。
  // @@@composer-three-tiers — assistant-ui composer 的清爽不是靠控件少,是靠**三档拉开**:
  //   一档 输入正文  15px + `vars.foreground`      ← 全卡唯一该被读的东西
  //   二档 底排整排  13px + `vars.foregroundMuted` ← 静止时退成背景,悬浮/展开才提到正文色
  //   三档 发送键    唯一的实心圆
  // ⚠️ 从前这里是 `color: vars.foreground` —— 与输入正文同色同字号。于是「Claude」「Opus」
  // 跟用户打的字一样黑,一排六个控件全在喊,眼睛没有落点,读成一串(owner「像是下饺子」)。
  // **病根是色阶没拉开,不是控件太多** —— 别靠删控件治它。
  //
  // 字号仍是 13px:模板那档是 12.5px,但咕咕字阶只有 11/13/15/17/20,且 `check-ui-visual-spec`
  // 把 12px / 14px / 半像素字号定成硬闸。所以这一档靠**颜色**拉开,不靠字号。
  //
  // @@@bottom-row-shape (2026-09-22,按 design.md 统一) —— 底排的触发器类(agent / 模型 /
  // 权限 / 附件)全部退回 `radiusMd`(8px)。原裁决是「全圆 + 2rem 高:与附件键、发送键同高同形,
  // 一排读成同一族」。被推翻的是**形**这一半:design.md 的 shape 表把 `--radius-capsule`(9999)
  // 只发给「switch, avatar, status dot」,并明写「Marketing CTAs are 8px rectangles. Never pills.」;
  // 而「一排读成同一族」这件事由**同高(2rem)+ 同色阶(二档灰)**保住,不需要药丸。
  // 发送键不动 —— 它是一枚 ink 实心点,语义就在 status dot 那一格。
  height: '2rem',
  alignItems: 'center',
  gap: '0.375rem',
  paddingLeft: '0.75rem',
  paddingRight: '0.75rem',
  borderRadius: tokenVars.radiusMd,
  border: '1px solid transparent',
  color: vars.foregroundMuted,
  fontSize: tokenVars.textSm,
  outline: 'none',
  transition: `color ${durFast}, background-color ${durFast}`,
  // A finger leaves :hover behind on what it tapped: only a pointer that can hover gets this.
  '@media': { '(hover: hover)': { selectors: { '&:hover:where(:not([data-popup-open]))': { backgroundColor: vars.surfaceHover, color: vars.foreground } } } },
  selectors: {
    // @@@state-ladder-mix 三态各归各档。以前 hover 与 popup-open 同取 surfaceBaseSelected(选中档),
    // 结果是:①悬浮直接跳到选中那一档,比同一排里的 `+`/用量圈(surfaceHover)深一倍;②菜单开着和
    // 单纯悬浮长得一模一样,开没开看不出来。
    '&[data-popup-open]': { backgroundColor: vars.surfaceSelected, color: vars.foreground },
    '&:active:not(:disabled)': {
      backgroundColor: `var(--em-surface-press, ${vars.surfaceSelected})`,
      color: vars.foreground,
    },
  },
});

/** Send button override — fully rounded pill shape. */
// flexShrink:0 —— toolbarRight 现在可收缩,发送键必须是那个不让位的,
// 否则长模型名会把它压成一条缝(该截断的是模型名,不是这颗按钮)。

/** Send / stop 共同的形状 —— 正圆。 */
export const sendButtonRound = style({ borderRadius: tokenVars.radiusFull, flexShrink: 0 });

/**
 * 发送键的配色(三档里的第三档)：**全卡唯一的实心圆**。
 *
 * 走 `foreground` / `surfaceBase` 而不是 primary 那对强调色 —— 这是模板的 ink:能发时是一颗
 * 与正文同色的实心圆,亮暗自动对调。咕咕的 accent 在 owner 那台机器上是中灰(实测 #7d7d7d),
 * 当"整排唯一的落点"太弱。
 *
 * 不能发时**不用 opacity 压暗**:半透明的深色圆看着像"能点但坏了"。换成"比卡片高一阶的浅底 +
 * 惰性前景",一眼是"还不能按",不是"按了没反应"。两个都取 token 而不是百分比硬编码:
 * 暗色下卡片自己就是深的,固定百分比会糊成一片。
 */
export const sendButtonInk = style({
  // A finger leaves :hover behind on what it tapped: only a pointer that can hover gets this.
  '@media': { '(hover: hover)': { selectors: { '&&:hover:where(:not(:disabled, [data-disabled]))': { backgroundColor: vars.foreground, opacity: 0.88 } } } },
  selectors: {
    '&&': {
      backgroundColor: vars.foreground,
      color: vars.surfaceBase,
      borderColor: 'transparent',
    },
    // @@@state-ladder-mix 实心圆走透明度阶梯 hover .88 → 按下 .78,与全产品的填充钮同一配方
    // (以前 hover 是 .9、且**没有按下态** —— 整排里唯一的落点按下去毫无反应)。
    '&&:active:not(:disabled):not([data-disabled])': {
      backgroundColor: vars.foreground,
      opacity: 0.78,
    },
    '&&:disabled, &&[data-disabled]': {
      opacity: 1,
      // @@@state-ladder-mix 这里要的是「比卡片高一阶的**中性**浅底」。以前取 surfaceBaseSelected,
      // 而统一阶梯后 selected 在浅色下带蓝 tint —— 蓝色的禁用圆读起来像"选中了",不像"还不能按"。
      // 换成中性的那一档(press 档 = 5% 中性叠色),深浅与原来相当,但不带色相。
      backgroundColor: `var(--em-surface-press, ${vars.surfaceBaseSelected})`,
      color: vars.foregroundPassive,
    },
  },
});

// 按钮从 1.5rem 长到 2rem,方块跟着从 0.5rem 到 0.75rem —— 模板的停止是 size-3。
// 不跟着长的话,大圆里嵌一个小方块会看着像没画完。
export const stopIcon = style({
  width: '0.75rem',
  height: '0.75rem',
  borderRadius: '0.0625rem',
  backgroundColor: 'currentColor',
});

// ── Context usage indicator ────────────────────────────────────────────────────

export const usageRing = style({ color: vars.foregroundMuted });
// The track is a gauge's, not a hairline: too faint, the filled part alone reads as a spinner.
export const usageRingTrack = style({ stroke: 'currentColor', opacity: 0.28 });
globalStyle(`${usageRing}[data-level="info"]`, { color: vars.foregroundInfo });
globalStyle(`${usageRing}[data-level="high"]`, { color: vars.surfaceWarningForeground });
globalStyle(`${usageRing}[data-level="warning"]`, { color: vars.foregroundConflict });
globalStyle(`${usageRing}[data-level="critical"]`, { color: vars.foregroundError });
export const usageHeader = style({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', paddingInline: 12 });
export const usageTitle = style({ color: vars.foregroundMuted, fontSize: tokenVars.textTiny });
export const usageHeaderActions = style({ display: 'flex', alignItems: 'center', gap: '0.25rem', minWidth: 0 });
export const usageHarness = style({
  display: 'inline-flex', alignItems: 'center', gap: '0.25rem', color: vars.foregroundMuted,
  fontSize: tokenVars.textTiny, whiteSpace: 'nowrap',
});
globalStyle(`${usageHarness} svg, ${usageHarness} img`, { width: 14, height: 14, flexShrink: 0 });
export const usageClose = style({
  display: 'grid', placeItems: 'center', width: '1.5rem', height: '1.5rem',
  borderRadius: tokenVars.radiusMd, color: vars.foregroundMuted,
  // Its × over the chevrons below it.
  marginInlineEnd: -5,
  selectors: { '&:hover, &:focus-visible:not([data-pointer-focus])': { backgroundColor: vars.surfaceHover } },
});

export const contextUsageFooter = style({
  margin: '12px -4px 0', padding: '4px 4px 0', borderTop: `1px solid ${vars.border}`,
  textAlign: 'center', color: vars.foregroundMuted, fontSize: tokenVars.textSm,
});
// A passive row uses the same horizontal inset as the acting rows, without their button behavior.
export const modelDetailRow = style([menu.menuRow, {
  justifyContent: 'space-between', cursor: 'inherit', userSelect: 'text',
}]);
/**
 * The model card's rows that act (thinking ›, context ›, Fast) and the choices of the lists they open are menu rows
 * (@@@one-menu-look): the card is a card, its acting rows look like every menu's.
 */
export const plainMenuRow = style([menu.menuRow, menu.menuButtonRow]);
export const plainSubmenuRow = style([plainMenuRow, menu.menuSubmenuRow]);
/** A rate in the card: a menu row's trailing note, ending where the notes before a chevron end. */
export const modelDetailRateValue = style([menu.menuRowTrailing, { fontVariantNumeric: 'tabular-nums', marginInlineEnd: 'var(--model-rate-inset, 0px)' }]);
export const modelDetailFastSwitch = style({
  display: 'inline-flex', alignItems: 'center', flexShrink: 0, width: '1.5rem', height: '0.875rem',
  border: `1px solid ${vars.borderPrimary}`, borderRadius: tokenVars.radiusFull, backgroundColor: vars.background,
  cursor: 'pointer',
  selectors: {
    '&[aria-checked="true"]': { backgroundColor: vars.backgroundNeutral },
    '&:disabled': { opacity: 0.5, cursor: 'not-allowed' },
  },
});

export const modelDetailFastThumb = style({
  width: '0.75rem', height: '0.75rem', borderRadius: tokenVars.radiusFull, backgroundColor: vars.foregroundMuted,
  pointerEvents: 'none',
  transition: `transform ${durFast} ${easeStandard}`,
  selectors: {
    [`${modelDetailFastSwitch}[aria-checked="true"] &`]: { transform: 'translateX(10px)', backgroundColor: vars.background },
  },
});
/** The thinking / context list beside the model card, or beside the usage panel's auto-compact row. */
export const detailSubmenu = style({ width: '11.5rem' });
export const contextThresholdInput = style({
  width: '100%', minHeight: '2rem', borderRadius: tokenVars.radiusMd, background: 'transparent',
  padding: '0.375rem 0.75rem', fontSize: tokenVars.textSm,
  selectors: { '&[aria-invalid="true"]': { color: vars.foregroundDestructive } },
});
export const contextThresholdError = style({
  padding: '0.25rem 0.75rem', color: vars.foregroundDestructive, fontSize: tokenVars.textTiny,
});
export const effortMenuLockedReason = style({
  padding: '0.25rem 0.75rem', color: vars.foregroundMuted, fontSize: tokenVars.textTiny,
});

/** Provider-reported cost. Rendered only for an explicitly known BYOK route. */
export const usageCostRow = style({
  marginTop: '0.625rem',
  marginInline: 12,
  fontSize: tokenVars.textTiny,
  color: vars.foregroundMuted,
});

export const usagePopover = style({ width: '16rem', padding: '8px 4px 4px', gap: '4px', selectors: { '&&': { backgroundColor: 'var(--menu-bg)' } } });
// Without the auto-compact row the last line is text, not a row: it keeps the surface's 12px.
export const usagePopoverBody = style({ minWidth: 0, selectors: { [`&:not(:has(${contextUsageFooter}))`]: { paddingBottom: 8 } } });

export const usageStatsRow = style({
  marginInline: 12,
  display: 'flex',
  alignItems: 'baseline',
  gap: '0.5rem',
  fontSize: tokenVars.textTiny,
});

export const usagePercent = style({
  fontSize: '1.375rem',
  fontWeight: 600,
  color: vars.foreground,
});

/**
 * `12.3k / 100k tokens` —— mono。design.md 给 mono 的工作里就有 **a count**
 * (「a command, a package name, a path, an identifier, a version, a count」),
 * 这一处正是那一格;2026-09-22 之前它走的是普通字体。
 */
export const usageTokenCount = style({
  fontFamily: tokenVars.fontMono,
  fontVariantNumeric: 'tabular-nums',
  color: vars.foregroundMuted,
  whiteSpace: 'nowrap',
});

export const usageBarTrack = style({
  margin: '8px 12px 0',
  height: '0.375rem',
  overflow: 'hidden',
  borderRadius: tokenVars.radiusFull,
  backgroundColor: vars.border,
});

export const usageBarFill = style({
  height: '100%',
  borderRadius: tokenVars.radiusFull,
  backgroundColor: vars.foreground,
});

export const usageBarFillWarn = style({
  backgroundColor: vars.surfaceWarningForeground,
});

/**
 * 模型清单本身不自己滚:滚动区是 `Combobox.List` 外面那层(primitive 的 ScrollContainer,装满 10 行才滚),
 * 末尾两条去路(`after`)也在里面,跟着清单一起滚(owner 11-25:「配置模型」是列表最后一行)。
 * ❌ 别在这里再挂 maxHeight/overflow:清单自己一滚,去路就又被挤到它外面、像钉死在底下。
 */
export const modelPanelList = style({ minWidth: '11rem' });
// A scrollbar that takes room (mac1: 4px) would sit on the right only and break the rows' left/right symmetry
// (owner 11-25): the model list's scroll area reserves the same gutter on both edges. Overlay scrollbars take none.
globalStyle(`.scroll-fade__viewport:has(> ${modelPanelList})`, { scrollbarGutter: 'stable both-edges' });
const mouseHost = '(hover: hover) and (pointer: fine)';

// ── Model trigger（底排右侧「5.6 Sol 轻度 ∨」）─────────────────────────────────

export const modelTriggerLabel = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  lineHeight: 1.25,
});

export const modelTriggerChevron = style({ flexShrink: 0, color: vars.foregroundMuted });

/**
 * 名字后面的思考档(「Opus 5.5 中」的「中」,owner 11-26)。次要文字色,且**不跟着悬停/展开提到正文色** ——
 * 名字提亮时它留在二档,主次靠这一步拉开。不收缩:窄到要让位时省略号落在名字上,档永远完整。
 */
export const modelTriggerEffort = style({
  flexShrink: 0,
  color: vars.foregroundMuted,
  lineHeight: 1.25,
  whiteSpace: 'nowrap',
});

// ── Model / effort 条目（#4981 A3，照 elements-model-selector 的解剖）─────────────
//
// 上游一条模型是「名字一行 + 灰色说明一行」，我们原来只有名字、说明折进 title。
// 说明是插件真声明过的数据（`ComposerModelOption.description`），折在 title 里等于
// 只有把鼠标停上去的人才看得见 —— 换成上游那种两行，信息回到眼前。
// ❌ 仍不给列表配搜索框：owner 定的，声明模型的 5 家最多 6 个，搜索是凭空的复杂度。

// ── 渐进披露:放不下时按档收标签(见 use-toolbar-disclosure.ts)──────────────────
//
// 只收「图标已经说得清」的那两个:agent 有品牌图形,权限有形状 + 颜色编码的图标。
// ❌ 不收「编程 | 通用」——owner 2026-08-21 定过选不了的那一头要留在原地并说明原因,
//    而且它是两段各有名字的分段控件,收成图标就退回只给一头起名的旧形态。
// 收起的名字仍在触发器的 title 里,悬浮可见。

export const agentTriggerLabel = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

export const permissionModeLabel = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})

/**
 * @@@composer-permission-icon 的配对规则 —— 图标与名字**互补**,永远只显示一个。
 *
 * 档 0/1:名字在 → 图标是重复,藏掉(owner 2026-09-07「感叹号图标也没必要」)。
 * 档 2/3:名字被下面那条收掉 → 图标是仅剩的身份,显出来。
 *
 * ⚠️ 这两条必须**一起看**:只加上面那条(藏图标)会让档 2 变成一个空药丸;
 * 只删 JSX 里的图标则连档 2 的补救都没有了。判据钉在
 * `apps/desktop/src/session/renderer/tests/browser/composer-permission-icon.test.tsx`。
 */
export const permissionModeIcon = style({ display: 'none' })

globalStyle(
  `[data-slot="composer-toolbar"]:is([data-disclosure="2"], [data-disclosure="3"], [data-disclosure="4"], [data-disclosure="5"], [data-disclosure="6"]) ${permissionModeIcon}`,
  { display: 'inline-flex' },
)

// 档 1:agent 名字让位。档 2 起:权限名字也让位。
// ⚠️ 每条都要把**比它高的档一起列进去**,否则再升一档时收起的东西会跑回来。
globalStyle(
  `[data-slot="composer-toolbar"]:is([data-disclosure="1"], [data-disclosure="2"], [data-disclosure="3"], [data-disclosure="4"], [data-disclosure="5"], [data-disclosure="6"]) ${agentTriggerLabel}`,
  { display: 'none' },
)
globalStyle(
  `[data-slot="composer-toolbar"]:is([data-disclosure="2"], [data-disclosure="3"], [data-disclosure="4"], [data-disclosure="5"], [data-disclosure="6"]) ${permissionModeLabel}`,
  { display: 'none' },
)

/** 上下文用量读数那颗(档 4 起让位)。 */
export const usageTrigger = style({
  width: '1.75rem', height: '1.75rem', padding: 0, borderRadius: tokenVars.radiusFull,
  flexShrink: 0, marginRight: '0.25rem',
})
/** 任务开始后换不了的 agent —— 静态的那颗图标(档 5 起让位;能选的那颗不收)。 */
export const agentLockedIndicator = style({})

// 档 4:用量读数让位。档 5:锁着的 agent 让位。档 6:模型名与强度让位,只剩厂商图形(没有图形的不收,靠 ellipsis)。
globalStyle(`[data-slot="composer-toolbar"]:is([data-disclosure="4"], [data-disclosure="5"], [data-disclosure="6"]) ${usageTrigger}`, { display: 'none' })
globalStyle(`[data-slot="composer-toolbar"]:is([data-disclosure="5"], [data-disclosure="6"]) ${agentLockedIndicator}`, { display: 'none' })
// 锁着的那颗是「这条会话是哪个 harness」的标,❌ 按禁用灰掉(control 的 :disabled 是 0.5 + 不接指针,标就淡得看不见、悬停也没提示)。
globalStyle(`[data-slot="composer-toolbar"] ${agentLockedIndicator}:is(:disabled, [data-disabled])`, { opacity: 1, pointerEvents: 'auto', cursor: 'default' })

// 档 3 原来收「编程 | 通用」那个分段控件;那个手动切换已删(展示跟设置 → 通用的「终端」开关走),这一档现在不收东西,
// 档号不挪,省得后面几档的规则跟着改。
//
// ❌ 试过「把三枚下拉箭头一起收掉」,owner 2026-09-05 看完实机对比判「箭头收了不合适」,已撤。
//
// 最后一档(= 档 6):该收的都收完还是放不下,才把「可压缩」打开,由模型名 ellipsis 收尾。
// ❌ 这两条必须钉在**最后一档**,别留在中间档:中间档一旦可压缩,行就塞得下了,
//    `scrollWidth > clientWidth` 消失,阶梯**再也爬不到下一档**(实测过,档位恒 0)。
//    加新档时这两条要跟着挪,否则新档是死的。
globalStyle(`[data-slot="composer-toolbar"][data-disclosure="6"] ${toolbarRight}`, {
  minWidth: 0,
  // 缺口要全落在右边这组(由模型名吃掉):左边那组的键一律不收缩(见 toolbarLeft),两组按 1:1 分摊的话,
  // 左组的键会越出自己的盒子、叠到模型键上(2026-11-26 实测:模型键带上思考档后,236px 里叠了 13px)。
  flexShrink: 1000,
})
globalStyle(`[data-slot="composer-toolbar"][data-disclosure="6"] ${agentTrigger}`, {
  minWidth: 0,
})

/**
 * 宿主塞进框里的带图标标签(会话底排的「新任务」、输入行最前那枚「新任务 ×」):文字包在
 * `[data-slot="composer-foldable-label"]` 里,最后一档(= 档 6)跟模型名一起收,只剩图标。
 * 没有图标的别挂这个 slot,❌ 收成一颗空按钮。输入行不在底排里,所以按整个框判:框里底排到了档 6 就收。
 */
globalStyle(`[data-slot="composer"]:has([data-slot="composer-toolbar"][data-disclosure="6"]) [data-slot="composer-foldable-label"]`, {
  display: 'none',
})

// ── Model panel（照 assistant-ui 的「With search, provider filters + groups」）──
//
// owner 2026-09-05 令严格套用那一版。上游用的是 Tailwind + shadcn 的语义类
// (`border-b`/`text-muted-foreground`/`data-pressed:bg-accent`),本仓不收 shadcn 类名,
// 所以逐条换成 token —— 换的是**写法**不是**形状**:间距、圆角、字号、按下态的强弱关系
// 都按上游那份照抄。

export * from './composer-thinking.css';

// ── 面板本体与行:数值取自上游**实测 computed style**,不是照着图估 ────────────────
//
//   面板  width 288px / border-radius 12px / padding 0
//   一行  padding 8px 36px 8px 12px / border-radius 8px / align-items flex-start / gap 8px
//
// 字号落到本仓的阶梯上(textSm 13px / textTiny 11px,上游是 14/12,本仓整体紧一档)——
// ❌ 不硬写 14px/12px:lint 有「禁止阶梯外字号」的闸,而且那会让这个面板比邻居大一号。

export const modelSettingNotice = style([menu.menuNote, { overflowWrap: 'anywhere' }]);

export const modelPanelContent = style({
  // ⚠️ **三条一起写**,只写 `width` 挡不住:primitive 的 `comboboxContent` 自带
  // `width/minWidth: var(--anchor-width)` + `maxWidth: var(--available-width)`,
  // 于是一个超长模型名会把面板按 max-content 撑开 —— 实测 1372px 的横幅
  // (`Some Vendor Very Long Model Name …` 那种 harness 真报得出的名字)。
  // 这个洞是 #5082 那条排版守卫移植过来之后当场抓到的,不是推理出来的。
  width: '19.5rem',
  minWidth: 'min(19.5rem, var(--available-width))',
  maxWidth: 'var(--available-width)',
});
// The list's scrollbar gutter stands in for the surface's own 4px, not beside it: rows start on every menu's edge.
// The setting notice keeps that 4 itself, handed down as a variable so `:has()` stays on the element it styles.
globalStyle(`${modelPanelContent}:has(${modelPanelList})`, { '@media': { [mouseHost]: { paddingInline: 0, vars: { '--model-panel-inset': '4px' } } } });
globalStyle(`${modelPanelContent} > ${modelSettingNotice}`, { marginInline: 'var(--model-panel-inset, 0px)' });

/**
 * @@@composer-panel-row — The composer's lists (model / agent / permission) use the menu's row (@@@one-menu-look);
 * only this is theirs: a name that takes its own width, so what follows it (a vendor tag, a Beta badge) sits right
 * after it, and that ellipsizes when long.
 */
export const composerRowName = style({
  flex: '0 1 auto',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

// ── 模型面板:单行清单 + 悬浮详情卡(#7056,owner 2026-10-10 对齐 Cursor) ────────────────
//
// owner 看着 Cursor 的模型下拉:「表达密度可以更丰富、更紧凑一点,悬浮在上面能看到详细信息的 detail 模型卡片」。
// ⇒ 一行只放 logo + 名字 + 行尾一小格(咕咕的模型写倍率),说明、上下文、推理档挪进悬浮卡。
// 厂商 logo 在行首的图标位:没有组头,这枚 logo 是行内认厂商的唯一线索,❌ 不能省。
// ❌ 别再回到两段式行:那一版一屏只放得下五六条,说明行又被 288px 的面板截成省略号,两头都没讲清。

/**
 * The search row above the model list (@@@model-search-field): the menu's search row, not stuck to the top (the list
 * scrolls in its own area below it). It reserves the same scrollbar gutter as the list, so the magnifier and the typed
 * text start where a row's icon and name start whatever the platform's scrollbar takes.
 */
export const modelSearchField = style({
  position: 'static', flexShrink: 0, overflow: 'hidden', scrollbarGutter: 'stable both-edges',
  '@media': { [mouseHost]: { marginInline: 0, paddingInline: 12 } },
});

/** A model row; the one whose detail card is open stays highlighted (`menuSubmenuRow`). */
export const modelRow = style([menu.menuSubmenuRow, {
  selectors: {
    '&[data-disabled][role="option"]': { pointerEvents: 'auto' },
    '&:focus-visible:not([data-pointer-focus])': { backgroundColor: 'var(--menu-item-hover)' },
    '&[data-route-repair-target]': { backgroundColor: 'var(--menu-item-hover)' },
  },
}]);

/** 认不出厂商的行那枚通用兜底图标:淡色,一眼看得出不是某家的 logo。 */
export const modelPanelItemIconFallback = style({ color: 'var(--menu-icon)' });

/** The row's far side: the rate, then the chosen row's check, whose slot every row keeps so the rates line up. */
export const modelPanelItemTrailing = style({ display: 'flex', alignItems: 'center', gap: '8px', marginLeft: 'auto', flexShrink: 0 });
export const modelPanelItemRate = style([menu.menuRowTrailing, { fontVariantNumeric: 'tabular-nums' }]);

/** The card's inline padding: the list a card row opens sits this far out, beside the card rather than over it. */
export const MODEL_DETAIL_PAD_X = 4;
/** What a card or list beside a menu leaves between the two surfaces, whichever menu it is. */
export const BESIDE_GAP = 4;

/** 悬浮详情卡本体。宽度随内容、但夹在一个窄区间里:卡跟着鼠标换行时不该忽宽忽窄得太厉害。 */
export const modelDetailCard = style({
  width: '16rem',
  maxWidth: 'var(--available-width)',
  padding: MODEL_DETAIL_PAD_X,
  // The menu's own ground (in the dark theme a step above a popover's): it stands beside one and holds its rows.
  selectors: { '&&': { backgroundColor: 'var(--menu-bg)' } },
  display: 'flex',
  flexDirection: 'column',
  gap: 0,
  color: vars.foreground,
});

export const modelDetailBody = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 'inherit',
  outline: 'none',
});

export const modelDetailHead = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '0.25rem',
  minWidth: 0,
  // Its text on the rows' text line, its rule across the surface like a menu's.
  margin: `0 -${MODEL_DETAIL_PAD_X}px 4px`,
  padding: '4px 16px 8px',
  borderBottom: `1px solid ${vars.border}`,
});
// 14px of chevron and the row's 8px gap.
globalStyle(`${modelDetailBody}:has([data-slot="popover-trigger"])`, { vars: { '--model-rate-inset': '22px' } });

export const modelDetailName = style({
  minWidth: 0,
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontWeight: 600,
  fontSize: fallbackVar(tokenVars.textSm, '13px'),
});

/** The provider's model description when the catalog supplies one. */
export const modelDetailTier = style({
  fontSize: tokenVars.textTiny,
  lineHeight: tokenVars.textTinyLineHeight,
  color: vars.foregroundMuted,
});

export const modelDetailSummary = style({
  margin: 0,
  padding: '4px 12px 8px',
  fontSize: tokenVars.textTiny,
  lineHeight: 1.45,
  color: vars.foreground,
});

/** 详情卡里那枚动作(「添加路由」):纯文字按钮,悬停给底色,与菜单项同一种手感。 */
export const modelPanelFooterAction = style({
  appearance: 'none',
  border: 0,
  background: 'transparent',
  padding: '0.25rem 0.375rem',
  borderRadius: tokenVars.radiusMd,
  fontSize: tokenVars.textTiny,
  lineHeight: tokenVars.textTinyLineHeight,
  color: vars.foregroundMuted,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  selectors: {
    '&:hover, &:focus-visible:not([data-pointer-focus])': { backgroundColor: vars.surfaceHover, color: vars.foreground },
  },
});

globalStyle(`${modelDetailBody} > ${modelPanelFooterAction}`, { alignSelf: 'flex-start', marginInline: 6, marginBottom: 4 });

/** 触发器上那枚,不需要 `mt` —— 触发器是单行、垂直居中。 */
export const modelTriggerIcon = style({
  display: 'flex',
  flex: 'none',
  alignItems: 'center',
  justifyContent: 'center',
  width: '0.875rem',
  height: '0.875rem',
  color: vars.foreground,
});

// @@@composer-last-shown - 读到之前顶着上次显示内容的那一枚,跟真触发器守同一套窄档规则,读到时不跳。
const modelTrigger = ':is([data-testid="composer-model-trigger"], [data-testid="composer-model-last"])'

// 档 6(见 @@@composer-toolbar-disclosure):触发器在这一档才可压缩,模型名先缩成省略号、再缩没,思考档不截、
// 厂商图形留着(owner 11-26:「窄的时候先把模型名缩成省略号,档位那个字不截」);下拉箭头这一档让位。
// 写在 modelTriggerIcon 定义之后 —— 模块按顺序求值,引用它的规则写在前面会读到未初始化的常量。
globalStyle(
  `[data-slot="composer-toolbar"][data-disclosure="6"] ${modelTrigger}:has(${modelTriggerIcon}) ${modelTriggerChevron}`,
  { display: 'none' },
)
// 这一档让位的只该是模型名:agent 那颗此时已只剩图形,❌ 跟着被压进权限键底下(实测 236px 新建任务框里两颗叠住)。
// 名字缩没了还放不下(新建任务框窄到约 230px 以下),模型这颗从右边裁,❌ 压到邻居身上。
globalStyle(`[data-slot="composer-toolbar"][data-disclosure="6"] :is([data-testid="composer-agent-trigger"], [data-testid="composer-agent-loading"])`, { flexShrink: 0 })
globalStyle(`[data-slot="composer-toolbar"][data-disclosure="6"] ${modelTrigger}`, { overflow: 'hidden' })

// 模型左边有锁着的 harness 标时,触发器不再画厂商图形:Codex 挨着 OpenAI、Claude 挨着 Anthropic 是两枚几乎一样的标。
// 档 5 起 harness 那颗让位,厂商图形回来,档 6 照旧只剩它。
globalStyle(
  `[data-slot="composer-toolbar"]:not([data-disclosure="5"], [data-disclosure="6"]):has(${agentLockedIndicator}) ${modelTrigger} ${modelTriggerIcon}`,
  { display: 'none' },
)

// Touch targets belong to the shared composer, including its chat hosts.
globalStyle(`${composerRoot}[data-mobile] [data-slot="composer-toolbar"] button`, { minHeight: 44, minWidth: 44 });

/** Auto mode keeps its selected shield visible alongside its name. */
export const permissionModeProvidedIcon = style({ display: 'inline-flex', flexShrink: 0 });
globalStyle(`${permissionModeProvidedIcon} svg`, { width: '0.75rem', height: '0.75rem' });
export const permissionModeDetail = style({
  width: '18rem', padding: '0.75rem 1rem', borderRadius: 'inherit', backgroundColor: 'var(--menu-bg)', fontSize: tokenVars.textSm, lineHeight: 1.5,
});
export const permissionModeCost = style({
  marginTop: '0.375rem', color: vars.foregroundMuted, fontSize: tokenVars.textTiny,
});
