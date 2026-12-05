import { style } from '@vanilla-extract/css';
import { svgDefaultSize } from '@session-ui/styles/effects/svg-helpers.css';

// The surface, rows, tick, title, line and search field are the one menu look (@@@one-menu-look,
// styles/recipes/menu.css.ts); only how a combobox lays them out is here.

export const positioner = style({
  isolation: 'isolate',
  zIndex: 'var(--z-menu, 50)',
});

export const comboboxTrigger = style([svgDefaultSize, {}]);

export const comboboxContent = style({
  width: 'var(--anchor-width)',
  maxWidth: 'var(--available-width)',
  minWidth: 'var(--anchor-width)',
  overflow: 'hidden',
  // @@@combobox-clamped-footer — 高度被 maxHeight 钳住时,收缩必须落在滚动列表上,
  // 不能是 overflow:hidden 把尾部(页脚,如模型菜单的思考滑杆)静默裁掉。
  // 弹层 = flex 列:头/页脚按内容高,唯一 min-height:0 的列表滚动区吃掉全部收缩
  // (ComboboxList 的 -2.25rem 预留只是旧保险,真正的分配由这里管)。
  display: 'flex',
  flexDirection: 'column',
});

/**
 * Outer wrapper that ScrollContainer renders — position context for the fade overlay.
 * 弹层钳制时这一层是唯一允许被压缩的 flex 项:flex-basis auto(不钳时按内容高),
 * min-height:0(钳时能缩到 0 以下由内部滚动接住),自身再当 flex 列让 viewport 跟着缩。
 */
export const comboboxListScroller = style({
  flex: '1 1 auto',
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
});

/**
 * Applied to the scroll viewport inside ScrollContainer.
 * overscrollBehavior must be on the actual scrolling element.
 * flex 链的最后一环:外层被压缩时 viewport 同步缩(ScrollContainer 的 maxHeight
 * 仍是不钳时的上限),溢出走它自己的 overflow-y 滚动。
 */
export const comboboxListViewport = style({
  overscrollBehavior: 'contain',
  flex: '1 1 auto',
  minHeight: 0,
});

export const comboboxList = style({
  scrollPaddingTop: '4px',
  scrollPaddingBottom: '4px',
});

/** The search field sits in the flex column above the scrolling list, not over it. */
export const comboboxSearch = style({ position: 'static', flexShrink: 0 });

/** The "nothing matches" note: only while the popup is empty (Base UI marks it `data-empty`). */
export const comboboxEmpty = style({
  display: 'none',
  selectors: { '[data-slot="combobox-content"][data-empty] &': { display: 'block' } },
});
