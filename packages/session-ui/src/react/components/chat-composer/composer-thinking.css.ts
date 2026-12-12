import { style } from '@vanilla-extract/css';
import { vars } from '@session-ui/theme/core/contract/contract.css';
import { tokenVars } from '@session-ui/theme/tokens.css';
import { durFast, easeStandard } from '@session-ui/styles/effects/animations.css';

/**
 * 底部「思考」那一段 —— 档位控件(owner 2026-09-17 指定)。
 *
 * ## 2026-10-10 缩小一号(下面那张实测表是 09-17 的原尺寸,形状照旧、只是整体变小)
 *
 * 模型行改成单行 30px 之后,owner:「思考那一块显得特别大,不够精致……前面那些都做得很精致,
 * 这里可以做得更统一一点」。原来整段 86px:13px 半粗读数一行、说明一行、24px 轨道配 24px 圆钮。
 * 现在:读数降到 11px(与标签、底部「管理模型」同一档字),说明跟在读数后面同一行,
 * 轨道 12px、圆钮 16px —— 由 24/28 按一半缩,保留胖轨道的形状。
 * ❌ 别再缩成一根线:试过 6/14(shadcn 的比例),owner 同日:「又改的太细了」。整段约 56px。
 * 填充收在圆心、圆钮比轨道高、刻点对圆心这三条不变,只是数换了。
 *
 * ## 尺寸来源:对着 owner 的两张原始截图**逐像素量的**,不是照着图估
 *
 * 截图 3840×2100 的 2× retina,下面都换算成 CSS px:
 *
 *   轨道      高 24(设备 130→178)、全圆角、底 #EBEBEB、外缘 1px #DDD
 *   圆钮      静止 **28**(设备 127→181),拖动时 **32**(设备 285→348),白,上下各探出轨道 2px
 *   填充      **铺到圆钮圆心底下**,被圆钮外那道 1px 亮环切出一条发丝缝 ——
 *             实测蓝色右缘沿圆钮的圆弧凹进去(295/291/288/286/285/284/284/285/287/289/292),
 *             与白色左缘始终隔 1–2 设备像素。⚠️ 第一版把填充**截在圆钮左缘**,
 *             于是圆头与正圆之间留下一块梭形空白 —— owner 2026-09-17 圈出来的就是它。
 *   刻点      直径 4、两端各缩进半个圆钮、等距;走过的是填充色掺白
 *   读数      14px 半粗,与填充同色系;下面一行 12px 灰
 *
 * ## 交互与动效(有出处,不是拍脑袋)
 *
 * Material 3「Sliders/Guidelines」:*The handle changes shape to indicate when it's pressed*;
 * *Slider with stop indicators: the handle snaps to the closest stop indicator while dragged*。
 * Smashing「Designing The Perfect Slider UX」:*we could also enlarge the handle … on tap and
 * when the slider is being dragged*、*change the color of the track*、以及最要紧的一条 ——
 * ***everything stays in sync … without noticeable lag; a slider should never freeze***。
 * ⇒ 所以 hover 只换颜色(不换形,与本包 hover 规约一致)、按下才变形;
 *   而**填充与圆钮必须同一条时间曲线**,拖动时更要一并关掉过渡(见 modelEffortIndicator)。
 *
 * ## 三处刻意不照抄
 *
 * ① **颜色不抄它的蓝。** 上游 #339CFF 是 accent 阶梯的**鲜亮档**;咕咕的
 *    `--composer-accent` 被宿主钉在 jade-12(近黑,发送键那颗),拿它铺 264px 会糊成一坨黑。
 *    按 Radix 阶梯各取各的:色块走 9、文字走 11。
 * ② **读数不抄它的对比度。** 上游 #339CFF 压白底只有 2.6:1,不合 WCAG AA;阶梯 11 是 4.56:1。
 * ③ **不抄它的居中。** 上游那张卡里只有这一个控件;咕咕这一段坐在一列左对齐的模型行下面。
 *
 * ## 已知取舍
 *
 * Smashing 那篇与 Microsoft 的 Win32 指南都说:**选项少于四个时滑杆不如单选按钮**
 * (*whenever only a few options are available, using a discrete slider … might feel a bit
 * awkward*)。咕咕已知的引擎都是 5–7 档,所以这里仍用滑杆;只有**恰好一档**时不画滑杆
 * (那是一条拖不动的死轨道,见 composer-model-menu.tsx 里 `effortItems.length > 1` 那道闸)。
 * 同文还建议关键刻点间距 ≥65px,264px 放 7 档只有 39px —— 我们靠**吸附**和键盘补偿,
 * 而不是把面板撑宽。
 */
export const modelEffortRow = style({
  display: 'flex',
  flexDirection: 'column',
  // ⚠️ 面板是 flex 列、清单那半边可滚。清单一长(实机 19 条模型)面板顶到 max-height 时,
  // 这一段作为 flex 项目会**被压扁**(实测同一份档位表在矮面板 73px、高面板 69.35px),
  // 读数那行的字先被挤掉。可滚的是清单,不是控件:这里钉死不缩。
  flexShrink: 0,
  // 三段之间的缝**不等宽**,因为它们不是三件并列的东西:
  // 「档名 + 它的说明」是同一句话的两半,贴紧(4px);滑杆是另一件事,离远一点(见下面的 marginTop)。
  // ⚠️ 原来三段一律 10px、上下各 10px 内边距 —— 整块 104px 里有 41px 是空白,
  // 而内容只有 63px(标题 20 + 说明 15 + 滑杆 28)。owner 2026-09-17:「再紧凑一点」。
  // 10-10 起说明并进了读数那一行,这里只剩「读数行」与「滑杆」两件(锁住时中间多一行原因)。
  gap: '0.375rem',
  paddingLeft: '0.75rem',
  paddingRight: '0.75rem',
  paddingTop: '0.5rem',
  paddingBottom: '0.5rem',
  borderTop: `1px solid ${vars.border}`,
  // #5627 —— 这一行是清单的**兄弟节点**、排在清单之后,位置本来就对;但它没有底,
  // 于是可滚的清单(ScrollContainer 封顶 + overflowY auto)从它**底下**滚过去,
  // 档位标签画在模型行上(owner 实测 8 对叠字)。用面板自己的背景 token,
  // ❌ 不新拍颜色、❌ 不用半透明、❌ 不动位置。
  backgroundColor: vars.surfaceBase,
});

/**
 * 读数那一行:`标签 读数 说明…… 复位`。
 *
 * ⚠️ **左对齐,不照抄上游的居中**(理由见抬头 ③)。标签与读数贴在一起而不是分居两端:
 * 「思考」是在说明「高」是什么,两个词离得越远这层关系越弱。
 *
 * 四个格子 `auto auto minmax(0,1fr) auto`:标签、读数按内容宽;**说明占 1fr**(它是被拉伸、
 * 也是被省略的那个 —— 档名比说明要紧);复位钮按内容宽贴最右。
 * `align-items: baseline` —— 文字三格按基线对齐;复位钮是纯图标、没有文字基线,
 * 它自己改回中线对齐(见 modelEffortReset)。
 */
export const modelEffortHeader = style({
  display: 'grid',
  gridTemplateColumns: 'auto auto minmax(0, 1fr) auto',
  alignItems: 'baseline',
  gap: '0.375rem',
  // ⚠️ 高度写死:档名是**会变的文字**,而中日韩字形的行盒比拉丁高 —— claude 活会话报的
  // 那份档位表恰好中英混排(`Default` / `低` / … / `UltraCode`),不写死就会在拖动时
  // 让整张面板抖 3.5px(实测)。1rem = 16px:11px 字 + 中日韩行盒放得下。
  height: '1rem',
});

export const modelEffortLabel = style({
  justifySelf: 'start',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: tokenVars.textTiny,
  lineHeight: tokenVars.textTinyLineHeight,
  color: vars.foregroundMuted,
});

/**
 * 当前档名 —— 这一段的主角:半粗、强调色的**可读档**(见抬头 ②)。
 * 10-10 起与标签同一档字号(原来大一档 13px,owner 嫌这一段「特别大」),主次靠字重和颜色分。
 */
export const modelEffortValue = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: tokenVars.textTiny,
  lineHeight: tokenVars.textTinyLineHeight,
  fontWeight: 600,
  color: 'var(--composer-effort-text)',
  selectors: {
    // 一档都没生效时这里写的是「默认」——它**不是一个档位**,所以❌ 不给强调色:
    // 强调色在这一段里的意思是"当前生效的那一档",拿它去染一个占位词会把这层意思说没。
    '&[data-armed="false"]': { color: vars.foregroundMuted, fontWeight: 500 },
  },
});

/**
 * 当前这一档是干什么的 —— 插件/harness 自己写的那句说明;锁住时换成锁住的原因。
 *
 * 这一行是**换控件时补回来的信息**:旧的一排药丸七个档名同时看得见,滑杆一次只显示一个。
 *
 * ⚠️ **颜色是 `foregroundMuted` 不是 `foregroundPassive`。** 后者在本产品里映到 `neutral-8`
 * (#BBB),那是**边框那一档**,不是文字档 —— 压在面板底色上只有 1.89:1,远不到 AA 的 4.5:1
 * (对抗审查实测)。这一行同时承载"这一档多深"与"为什么改不了",是整段里最不该读不清的字。
 * ⚠️ 10-10 起它是读数行里的第三格(原来独占一行):读数行高度写死,所以拖过一个没说明的档
 * 也不会让面板跳 —— 原来「有一档带说明就恒占一行」那条规矩的目的,换个位置照样守住。
 */
export const modelEffortHint = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: tokenVars.textTiny,
  lineHeight: tokenVars.textTinyLineHeight,
  color: vars.foregroundMuted,
});

/**
 * 锁住时的原因 —— 单独一行。这句是**操作指引**(「创建任务时可以选」),挤进读数行会被省略号
 * 把最要紧的后半句吃掉 —— 用户被告知"不行",却没被告知"那该怎么办"。
 * 这一态整条会话不变,放它长到两行不会造成抖动。
 */
export const modelEffortLockedHint = style({
  maxHeight: '1.875rem',
  overflow: 'hidden',
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  fontSize: tokenVars.textTiny,
  // ⚠️ 写成定值而不是倍数:11px × 1.3 = 14.3px 落在 15px 的盒子里只剩 0.7px 余量,
  // 换一种中日韩字体行盒一高就会把字底裁掉。
  lineHeight: '0.9375rem',
  color: vars.foregroundMuted,
});

/**
 * 复位到模型默认档。
 *
 * ❌ 不常驻:没有覆盖(当前就是默认档)时整个不渲染 —— 一枚点了什么也不会发生的按钮
 * 就是仓规里零容忍的假控件。
 * ⚠️ 命中区 **24×24**(WCAG 2.5.8 AA 的下限),图标仍是 12 —— 靠负外边距把多出来的
 * 高度吃掉,免得顶坏 `modelEffortHeader` 那个写死的 1rem。
 */
export const modelEffortReset = style({
  justifySelf: 'end',
  // 这一行是 baseline 对齐(为了 11px 标签与 13px 读数);纯图标按钮没有文字基线,
  // 浏览器会拿它的下边缘当基线,于是图标被顶高 —— 它按中线对齐才对。
  alignSelf: 'center',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '1.5rem',
  height: '1.5rem',
  marginTop: '-0.25rem',
  marginBottom: '-0.25rem',
  // 图标 12px 装在 24px 的点击盒里,两边各内缩 6px;而轨道是贴着内容边的 ——
  // 不拉回来的话右边会比左边空一截。拉 6px 之后左右都与轨道齐平(实测各 0.00px)。
  // ⚠️ 这个数跟着**图标尺寸**走:图标改大改小,这里要跟着改,否则右边会重新歪出去
  //    (上一版按 14px 算的 5px 就留下了 1px 的错位)。
  marginRight: '-0.375rem',
  padding: 0,
  border: 'none',
  borderRadius: tokenVars.radiusSm,
  background: 'transparent',
  color: vars.foregroundMuted,
  cursor: 'default',
  transition: `color ${durFast} ${easeStandard}, background-color ${durFast} ${easeStandard}`,
  selectors: {
    '&:hover': { color: vars.foreground, backgroundColor: vars.surfaceHover },
    '&:focus-visible:not([data-pointer-focus])': { outline: `1px solid ${vars.borderPrimary}`, outlineOffset: '1px' },
  },
});

export const modelEffortAxis = style({
  display: 'flex',
  alignItems: 'center',
  gap: '0.5rem',
  boxSizing: 'border-box',
});

export const modelFastMode = style([modelEffortReset, {
  flexShrink: 0,
  width: 'auto',
  height: '1.5rem',
  borderRadius: tokenVars.radiusFull,
  margin: 0,
  cursor: 'pointer',
  selectors: {
    '&[aria-pressed="true"]': { color: 'var(--live)' },
    '&[data-phone-fast]': { height: '2.75rem' },
    '&:hover': { backgroundColor: 'transparent' },
    '&:disabled': { cursor: 'default' },
  },
}]);

/** Owner-approved Fast capsule dimensions; its phone hit area stays outside the visible pill. */
export const modelFastModePill = style({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '0.25rem',
  boxSizing: 'border-box',
  height: '1.5rem',
  paddingInline: '0.5rem',
  border: `1px solid ${vars.borderPrimary}`,
  borderRadius: tokenVars.radiusFull,
  color: vars.foregroundMuted,
  fontSize: '0.75rem',
  lineHeight: 1,
  whiteSpace: 'nowrap',
  selectors: {
    [`${modelFastMode}[data-phone-fast] &`]: { height: '2rem', paddingInline: '0.75rem', fontSize: '0.8125rem' },
    [`${modelFastMode}[aria-pressed="true"] &`]: {
      color: 'var(--live)',
      backgroundColor: 'color-mix(in srgb, var(--live) 18%, transparent)',
      borderColor: 'transparent',
    },
  },
});

/** 圆钮比轨道大,需要一道投影把自己托起来。这是这颗控件唯一的投影,别再往别处加。 */
const EFFORT_THUMB_LIFT = 'var(--shadow-lift)';

/** 轨道 12、圆钮 16(按下约 18)—— 10-10 缩小后的数,原来的 24/28/32 见抬头那张实测表。 */
const EFFORT_TRACK_HEIGHT = '0.75rem';

/**
 * 圆钮直径。**这是唯一的真源**,连 tsx 里算填充宽度也从这个自定义属性取 ——
 * ⚠️ 别在别处再写一遍 1.75rem:填充末端必须落在圆钮**圆心**上,
 * 两处各写一个字面量的话,改直径时漏掉一处,owner 2026-09-17 圈的那块梭形空白当场复发。
 */
export const EFFORT_THUMB_VAR = '--composer-effort-thumb';
const EFFORT_THUMB_SIZE = `var(${EFFORT_THUMB_VAR})`;
/** 半个圆钮 = 刻点层左右的缩进,也是 `thumbAlignment="edge"` 下圆心的活动边界。 */
const EFFORT_THUMB_HALF = `calc(${EFFORT_THUMB_SIZE} / 2)`;

/**
 * 轨道底色也走自定义属性:圆钮那道环要**跟轨道同色**才隐形(它只该在填充那侧显形,
 * 切出上游那条发丝缝)。写死成 surfaceHover 的话,鼠标一停轨道变色、环不变,
 * 未填充那半圈就现出一道 1px 异色边(实测浅色 0.9386 vs 0.8868)。
 * 圆钮是轨道的子节点,所以在轨道上改这个变量,环会跟着变。
 */
// ⚠️ 与契约里的 `--composer-effort-track` **不能同名**:这一支是「轨道此刻是什么色」的
// 中转(hover 时改它,圆钮那道环跟着变),同名会变成 `--x: var(--x)` 的自引用而整支失效。
const EFFORT_TRACK_VAR = '--composer-effort-track-now';

/**
 * 动效时长同样走自定义属性,而不是靠选择器权重去覆盖。
 * ⚠️ 这是踩过的坑:位置过渡挂在 `:focus-within`(0,3,0)上之后,
 * `@media (prefers-reduced-motion)` 那条裸类规则(0,1,0)**永远赢不了**,媒体查询不加权重 ——
 * 于是"减少动态效果"被悄悄架空。自定义属性没有这个问题:元素**自己**声明的值
 * 永远压过从祖先继承来的值,与祖先那条规则的权重无关。
 */
const EFFORT_MOVE_VAR = '--composer-effort-move';
const EFFORT_PRESS_VAR = '--composer-effort-press';

/**
 * 档与档之间那一跳的时长与曲线。
 *
 * ⚠️ owner 2026-09-18:「按钮没有拖拽动画，很死板很僵硬」。第二个僵硬源就在这里 ——
 * 我原来在拖动期间把位置过渡**关掉**，注释写的理由是「跟手」。但这是**离散档位**的滑杆：
 * 圆钮只能落在 6 个点上，根本不可能待在手指底下。关掉过渡的结果不是"跟手"，
 * 是每跨一格**瞬移 47px**（实测档距）。
 * ⇒ 正确形态是让它在档与档之间**吸过去**：110ms + 轻微回弹的曲线，手感是磁吸而不是瞬移。
 * 曲线末端过 1 一点点（1.28）是刻意的，那一下轻微的"顶"就是"咔哒"感的来源；
 * 幅度实测 ≈ 3px，小于圆钮半径，所以填充的过冲整段藏在圆钮底下，看不见破绽。
 */
const EFFORT_SNAP_DUR = '110ms';
const EFFORT_SNAP_EASE = 'cubic-bezier(0.34, 1.28, 0.64, 1)';
/** 按下时放大到 32/28。⚠️ 用 scale 不用改宽高:`thumbAlignment="edge"` 拿**布局尺寸**算缩进,
 *  真把圆钮改大会让圆心当场平移,拖动中整条对不齐。 */
const EFFORT_THUMB_PRESS_SCALE = 1.143;

export const modelEffortSlider = style({
  display: 'block',
  width: '100%',
  minWidth: 0,
  vars: {
    [EFFORT_THUMB_VAR]: '1rem',
    // 位置过渡默认**关**:Base UI 头两帧还没量出圆钮宽度、位置是 0,
    // 常开的话每次打开面板圆钮都从最左滑到当前档(逐帧实测 13ms=0px → 164ms=61px),
    // 那是把库内部的一次布局补正演成了入场动画。
    [EFFORT_MOVE_VAR]: '0ms',
    [EFFORT_PRESS_VAR]: durFast,
  },
  selectors: {
    // 焦点进了滑杆,位置变化才真是人调出来的,这时候才值得演。
    '&:focus-within': { vars: { [EFFORT_MOVE_VAR]: EFFORT_SNAP_DUR } },
    // 拖动中**也要动** —— 见 EFFORT_SNAP_DUR 抬头:离散档位没有"跟手"可言,
    // 关掉过渡等于每跨一格瞬移。写在 focus-within 后面,同权靠源序压住它。
    '&[data-dragging]': { vars: { [EFFORT_MOVE_VAR]: EFFORT_SNAP_DUR } },
  },
});

export const modelEffortControl = style({
  display: 'flex',
  alignItems: 'center',
  width: '100%',
  // 比轨道高 4px —— 给探出来的那半圈圆钮留位置,❌ 别让它被行高裁掉。
  height: EFFORT_THUMB_SIZE,
  // 指针拖动期间别让浏览器把它当成滚动手势 —— 触控板横向滑动会把面板滚走。
  touchAction: 'none',
  // Smashing:*the safest option would be to use `pointer` … as the user grabs the handle,
  // we could change the cursor to `grab`, and as it then wanders across the track, `grabbing`*。
  cursor: 'pointer',
  selectors: {
    [`${modelEffortSlider}[data-dragging] &`]: { cursor: 'grabbing' },
    // @@@session-options-disabled —— 会话中途还改不了档位时:在、看得出、点不动。
    // ⚠️ 压暗**只压轨道那几件**(见 modelEffortTrack / Ticks / Indicator),
    // ❌ 不压整颗控件:那会把圆钮 —— 唯一能抓的东西 —— 压成全面板最淡的一块(实测 1.07:1)。
    '&[data-disabled]': { cursor: 'default' },
  },
});

export const modelEffortTrack = style({
  position: 'relative',
  width: '100%',
  height: EFFORT_TRACK_HEIGHT,
  borderRadius: tokenVars.radiusFull,
  vars: { [EFFORT_TRACK_VAR]: 'var(--composer-effort-track)' },
  backgroundColor: `var(${EFFORT_TRACK_VAR})`,
  // 上游轨道外缘有一道 1px 的深线(#DDD 压在 #EBEBEB 上)—— 它把"轨道"从面板底色里划出来。
  // 用内阴影而不是 border:border 会把圆钮的定位基准往里缩 1px,刻点就跟圆心对不齐了。
  boxShadow: `inset 0 0 0 1px ${vars.border}`,
  transition: `background-color ${durFast} ${easeStandard}`,
  '@media': { '(prefers-reduced-motion: reduce)': { transition: 'none' } },
  selectors: {
    // hover **只换颜色不换形** —— 本包 hover 规约如此,而"变形"留给按下那一刻(见抬头)。
    // 改的是变量不是 background-color:圆钮那道环引用同一个变量,才跟得住。
    [`${modelEffortControl}:hover:not([data-disabled]) &`]: {
      vars: { [EFFORT_TRACK_VAR]: 'var(--composer-effort-track-hover)' },
    },
    // ⚠️⚠️ 置灰这里**绝对不能用 opacity**。DOM 是 Control > Track > [填充, 刻点, 圆钮],
    // opacity 是**组透明度**、作用于整棵子树 —— 压轨道等于把圆钮一起压暗,
    // 而圆钮是唯一说明"现在停在哪一档"的那一笔。2026-09-17 找茬审查抓到的就是这个:
    // 代码写 opacity: 0.55,注释却写着"❌ 不压圆钮",两边正好相反,而守卫它的断言
    // 读的是圆钮**自己**的 opacity(永远 1),看不见祖先的组透明度,所以一路绿着放行。
    // 现在改成**只去掉那道外缘线**:轨道变平,状态由"填充退成中性灰 + 刻点变淡"来说。
    [`${modelEffortControl}[data-disabled] &`]: { boxShadow: 'none' },
  },
});

/**
 * 走过的那一段。
 *
 * ⚠️ **宽度自己算,不用 `Slider.Indicator`**:它按纯百分比铺(`width: <value>%`),而
 * `thumbAlignment="edge"` 下圆钮走的是"缩进半个圆钮"之后的那一段,两者对不上。
 * 算式是 `(整宽 − 一个圆钮) × 档位比例 + 半个圆钮` —— **末端恒等于圆钮圆心**,于是填充
 * 整段躲在圆钮底下,由圆钮那道 1px 环切出上游那条发丝缝(见抬头的实测)。
 * 右端**不给圆角**:给了的话在轨道上下边缘处填充会比圆钮先收口,露出一个缺角。
 *
 * ⚠️ 过渡与圆钮**同一条曲线**,且 `[data-dragging]` 时一并关掉 —— 拖动要 1:1 跟手,
 * 点轨道/按方向键才滑过去。两者不同步就是 Smashing 点名的那条:
 * *everything stays in sync … a slider should never freeze*。
 */
export const modelEffortIndicator = style({
  position: 'absolute',
  insetInlineStart: 0,
  top: 0,
  bottom: 0,
  // 逻辑属性而不是物理四角:填充的**固定端**那头留圆角、活动端切平。
  // 写死 `9999 0 0 9999` 的话,从右往左的语言里两头正好调转。
  borderStartStartRadius: tokenVars.radiusFull,
  borderEndStartRadius: tokenVars.radiusFull,
  backgroundColor: 'var(--composer-effort-fill)',
  // 时长从变量取(默认 0ms,焦点进了滑杆才是 durMed)—— 开/关这件事在滑杆根上决定,
  // 见 modelEffortSlider。这里只负责"跟着那个时长走"。
  transition: `width var(${EFFORT_MOVE_VAR}) ${EFFORT_SNAP_EASE}`,
  // 「减少动态效果」:把变量设在**自己身上**。元素自己声明的自定义属性永远压过继承来的,
  // 所以无论根上那几条选择器权重多高,这里都关得掉(❌ 靠 @media 去覆盖高权重选择器是关不掉的)。
  '@media': { '(prefers-reduced-motion: reduce)': { vars: { [EFFORT_MOVE_VAR]: '0ms' } } },
  selectors: {
    // 锁住时填充**退成中性灰**:它不再表达"你调到了这里",只表达"当前停在这里"。
    // 这也是把"锁住"与"一档都没选"分开的那一笔 —— 两者此前都是一层半透明,像素几乎相同。
    [`${modelEffortSlider}[data-disabled] &`]: { backgroundColor: vars.foregroundPassive },
  },
});

/** 刻点层:左右各缩进半个圆钮,刻点才与圆心对齐(见 EFFORT_THUMB_HALF)。 */
export const modelEffortTicks = style({
  position: 'absolute',
  top: 0,
  bottom: 0,
  left: EFFORT_THUMB_HALF,
  right: EFFORT_THUMB_HALF,
  pointerEvents: 'none',
  selectors: {
    [`${modelEffortSlider}[data-armed='false'] &`]: { opacity: 0.5 },
    [`${modelEffortSlider}[data-disabled] &`]: { opacity: 0.55 },
  },
});

/**
 * 一档一个刻点。
 *
 * 走过的那几档翻成**填充色掺白**。上游实测那个亮点是 #77BBFF 压在 #339CFF 上 ——
 * 换算下来是白掺 **33%**((0x77−0x33)/(0xFF−0x33));我们用 **45%**,因为 33% 在上游
 * 自己身上也只有 1.41:1,几乎看不见。形照抄,看不清的地方不抄(与读数那条同一个取舍)。
 *
 * ⚠️ 掺的那个「白」取 `--composer-effort-knob` 而不是裸 `#fff`(2026-09-22,按 design.md
 * 「never write `#fff` …」)。它就是同一颗圆钮用的那枚纯白 token —— 刻点是「圆钮走过的痕迹」,
 * 与圆钮同源才是对的,两处各写一个字面量本来就是同一个值抄了两遍。
 */
export const modelEffortTick = style({
  position: 'absolute',
  top: '50%',
  width: '0.1875rem',
  height: '0.1875rem',
  borderRadius: tokenVars.radiusFull,
  transform: 'translate(-50%, -50%)',
  backgroundColor: vars.foregroundPassive,
  selectors: {
    '&[data-filled]': {
      backgroundColor:
        'color-mix(in srgb, var(--composer-effort-knob) 45%, var(--composer-effort-fill))',
    },
    // 锁住时填充是中性灰,亮点跟着退成白的一半,否则会在灰条上留几个绿点。
    [`${modelEffortSlider}[data-disabled] &[data-filled]`]: {
      backgroundColor: 'color-mix(in srgb, var(--composer-effort-knob) 55%, transparent)',
    },
  },
});

/**
 * 圆钮:静止直径 28,压在 24 的轨道上、上下各探出 2px —— 这是它区别于"开关拨钮"的那一笔。
 *
 * 那道 `0 0 0 1px` 的**轨道色环**不是装饰:填充铺到圆钮底下,靠它切出上游那条发丝缝
 * (实测 1–2 设备像素),缝没了就是"一条药丸直接撞上一个圆"。在未填充的一侧它与轨道同色、
 * 看不见,所以只在需要它的地方起作用。
 *
 * ❌ **不参与置灰**:圆钮是唯一能抓的东西,压暗它等于把控件的把手藏起来。
 */
export const modelEffortThumb = style({
  width: EFFORT_THUMB_SIZE,
  height: EFFORT_THUMB_SIZE,
  borderRadius: tokenVars.radiusFull,
  backgroundColor: 'var(--composer-effort-knob)',
  // 那道环要跟轨道**同色**才隐形 —— 它只该在填充那一侧显形,切出上游那条发丝缝。
  // 取的是轨道那个变量(圆钮是轨道的子节点,继承得到),所以 hover 轨道变色时它跟着变;
  // 写死颜色的话,鼠标一停,未填充那半圈就现出一道 1px 异色边。
  boxShadow: `0 0 0 1px var(${EFFORT_TRACK_VAR}), ${EFFORT_THUMB_LIFT}`,
  // 两段时长都从变量取:按下的形变一直开着(那是对当下这一下的回应),
  // **位置**默认 0ms —— 理由见 modelEffortSlider 上那段实测(开场从最左滑过来)。
  transition: `inset-inline-start var(${EFFORT_MOVE_VAR}) ${EFFORT_SNAP_EASE}, transform var(${EFFORT_PRESS_VAR}) ${EFFORT_SNAP_EASE}`,
  // 「减少动态效果」:位置与形变一起关,且设在**自己身上**才关得掉,理由见 modelEffortIndicator。
  '@media': {
    '(prefers-reduced-motion: reduce)': {
      vars: { [EFFORT_MOVE_VAR]: '0ms', [EFFORT_PRESS_VAR]: '0ms' },
    },
  },
  selectors: {
    // M3 现行版原话是 *a vertical handle that narrows when pressed*
    // (m3.material.io/components/sliders/overview,2026-09-17 核)——形状随按压变,是这一类
    // 控件的通例。M3 那颗把手是竖条、按下变窄;咱们照的是 Codex/macOS 的圆钮,所以取的是
    // "按下要有形变"这条原则,不是它那个形状。上游实测静止 28 / 拖动 32。
    '&:active': { transform: `scale(${EFFORT_THUMB_PRESS_SCALE})` },
    [`${modelEffortSlider}[data-dragging] &`]: { transform: `scale(${EFFORT_THUMB_PRESS_SCALE})` },
    '&:focus-visible:not([data-pointer-focus])': { outline: `2px solid ${vars.borderPrimary}`, outlineOffset: '2px' },
  },
});
