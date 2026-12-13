/**
 * @@@focus-modality — 焦点环只跟键盘导航走(@@@focus-visible-7333 的补全)。
 *
 * Chromium 把「元素已聚焦时的任何一次按键」都当成键盘交互:鼠标点了一个按钮、再单按一下 Shift(截图快捷键 Win+Shift+S、
 * ⌘⇧4 就是这样),它就开始匹配 :focus-visible,画出键盘焦点环(11-10 owner 截图里「Added by you」的蓝框,父提交实测复现)。
 *
 * 这里记一个全局的输入模态:按下指针 ⇒ 指针模态;按下一个导航键(不是修饰键、也没按着 Ctrl / ⌘ / Alt 的组合 —— 那是快捷键)
 * ⇒ 键盘模态。指针模态期间,**持有焦点的那个元素**带 `data-pointer-focus`。焦点样式统一写成
 * `:focus-visible:not([data-pointer-focus])`(Tailwind 的 `focus-visible:` 变体在 tailwind.css 里改成同一个选择器),
 * 于是 Tab、方向键、Enter、Space 照常出环,单按修饰键、快捷键不出。
 *
 * @@@mark-on-the-focused-element — 标记只挂在焦点元素自己身上,❌ 挂根元素。会因它变样子的只有焦点元素一个;挂在 <html> 上、
 * 选择器写成 `:not([data-pointer-focus] *)` 时,Blink 认不出该重算谁,每次鼠标 ↔ 键盘切换都把整份文档重算一遍
 * (8.8k 节点的页面一次 12.7k 元素,随页面大小线性涨)。
 *
 * @@@kbd-focus-within — 键盘焦点落在一个「显形范围」里(含它自己)时,这个范围带 `data-kbd-focus-within`(指针模态不带)。
 * 悬停才露的控件「指针在上面或键盘停在里面」时显形,读的就是它:`:where(.group\/row)[data-kbd-focus-within] .x`。
 * 范围 = Tailwind 的 group(`group`、`group/x`,那些变体就读这个)和写了 `data-kbd-scope` 的元素;❌ 每一层祖先都标:
 * 属性的失效集只按属性名记,消息列表这种大祖先一被标,里面每一条消息的归属标签都要重算(300 条 = 300 次)。❌ `:focus-within`:
 * 鼠标点过留下的焦点也算,点完把指针挪走控件还露着,直到点别处。❌ `A:has(:focus-visible) B`:`:has()` 不在被设样式的
 * 元素自己身上,Blink 给这类规则只留一个失效集,被标的祖先里每次增删节点都重算一批后代(check-css-parses @@@wide-invalidation)。
 * 祖先上的属性选择器只作废右边点名的那几种后代。
 */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'CapsLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'Symbol'])

const POINTER_FOCUS_ATTRIBUTE = 'data-pointer-focus'
const KEYBOARD_FOCUS_WITHIN_ATTRIBUTE = 'data-kbd-focus-within'

/** 这次按键算不算键盘导航:修饰键本身、按着 Ctrl / ⌘ / Alt 的组合都不算;Shift+Tab 算。 */
function isNavigationKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): boolean {
  return !MODIFIER_KEYS.has(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey
}

let navigationKeyCount = 0

/** How many navigation keys have been pressed so far: a touch hold's claim ends at the next one (@@@hold-claim). */
export function navigationKeys(): number {
  return navigationKeyCount
}

function isRevealScope(el: Element): boolean {
  if (el.hasAttribute('data-kbd-scope')) return true
  for (const name of el.classList) if (name === 'group' || name.startsWith('group/')) return true
  return false
}

function installFocusModality(doc: Document): void {
  let pointer = false
  const mark = (target: EventTarget | null, on: boolean) => {
    // <body> holds focus when nothing does: it has no focus style, so it never carries the mark.
    if (target instanceof Element && target !== doc.body && target !== doc.documentElement) target.toggleAttribute(POINTER_FOCUS_ATTRIBUTE, on)
  }
  const markWithin = (target: EventTarget | null, on: boolean) => {
    for (let el = target instanceof Element ? target : null; el && el !== doc.body && el !== doc.documentElement; el = el.parentElement) {
      if (isRevealScope(el)) el.toggleAttribute(KEYBOARD_FOCUS_WITHIN_ATTRIBUTE, on)
    }
  }
  // capture:先于组件自己的处理(Tab 的默认焦点移动在 keydown 之后发生,新焦点出来时已是键盘模态)。
  doc.addEventListener('pointerdown', () => { pointer = true; mark(doc.activeElement, true); markWithin(doc.activeElement, false) }, true)
  doc.addEventListener('keydown', (event) => {
    if (!isNavigationKey(event)) return
    navigationKeyCount++
    pointer = false
    mark(doc.activeElement, false)
    markWithin(doc.activeElement, true)
  }, true)
  doc.addEventListener('focusin', (event) => { mark(event.target, pointer); markWithin(event.target, !pointer) }, true)
  doc.addEventListener('focusout', (event) => { mark(event.target, false); markWithin(event.target, false) }, true)
}

if (typeof document !== 'undefined') installFocusModality(document)
