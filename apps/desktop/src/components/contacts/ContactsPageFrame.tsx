import { useCallback, useEffect, useMemo, useState, type PointerEvent, type ReactNode } from 'react'
import { useBackLayer } from '../ui/sheetStack'
import { DrawerContext } from './contactsDrawer'
import { Pane, PaneHeader } from '../ui/Pane'
import { ModalBack } from '../ui/ModalClose'
import { IconButton } from '../ui/IconButton'
import { PhoneOwnServerButton } from '@/pages/login/OwnServer'
import { PhoneChatChevronLeft } from '@/lib/icons'
import { useMobileShell } from '@/hooks/useMobileShell'
import { ct } from './contactsPanelStyles'

// 通讯录桌面右侧的同一副版式:页头(标题 + 计数) · 可滚的正文 · 右边一列抽屉(浮在正文右侧之上,正文宽度不变、不重排)。
// 分组页、搜索结果、新的请求都住在它里面 —— 同一处页头、同一列抽屉,切换时版式不跳。
// 抽屉的内容两种来法:父组件直接给(`drawer`,分组页 / 搜索的联系人资料),或者正文里的某一行把自己的详情送进来
// (`useDrawerPortal`,见 contactsDrawer;新的请求那几种行各自持有自己的详情与动作)。同一时刻只开着最后打开的那一份。

// data-pane-close: the drawer is the window's right column, so headers inside it leave the corner its room (tokens.css, next to
// atWindowEdge). data-drawer: they also leave its back (below) its room on the left (desktop-shell.css).
const drawerClass = 'absolute inset-y-0 right-0 z-20 flex w-[var(--contacts-drawer-w)] max-w-full flex-col border-l border-[var(--border)] bg-[var(--bg)] shadow-[var(--shadow-overlay-panel)] empty:hidden'
// 点在正文的空白处才关抽屉:点到行、卡片或任何控件是在用它们(点另一行 = 抽屉直接换成那一份)。
const IN_USE = '.gg-row, button, a, input, textarea, select, [role=button], [role=option], [contenteditable], [data-contact-id], [data-group-id]'

// Leaving the drawer is going back, as from a page inside Settings: Settings' back, at the left of the drawer's header row; the
// top-right corner is the modal's ✕ alone (@@@page-modal-close).
export function DrawerBack({ onBack }: { onBack: () => void }) {
  return <span data-drawer-back="" className="absolute z-10"><ModalBack label={ct('common.back')} onBack={onBack} /></span>
}

// @@@1944 返回只在手机整页传入；保留紧凑页头，44px 触控目标交给 ModalBack。
export function ContactsPanelHeader({ title, onBack }: { title: string; onBack?: () => void }) {
  const mobile = useMobileShell()
  if (mobile && onBack) return (
    <div data-phone-header-row="" className="flex shrink-0 gap-[9px] px-2 text-[length:var(--font-title)] font-semibold">
      <IconButton data-phone-header-round="" aria-label={ct('common.back')} onClick={onBack}><PhoneChatChevronLeft /></IconButton>
      {title}
      <PhoneOwnServerButton />
    </div>
  )
  return (
    <div className="window-drag-region flex shrink-0 items-center gap-[9px] px-4 pb-3 pt-4 text-[length:var(--font-title)] font-semibold [-webkit-app-region:no-drag]">
      {onBack && <span className="-my-2.5 -ml-2.5 inline-flex"><ModalBack label={ct('common.back')} onBack={onBack} /></span>}
      {title}
    </div>
  )
}

export function ContactsPageFrame({ title, subtitle, actions, drawer, onCloseDrawer, testId, children }: {
  title: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  drawer?: ReactNode | null
  onCloseDrawer?: () => void
  testId?: string
  children: ReactNode
}) {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const [owner, claim] = useState<string | null>(null)
  const slot = useMemo(() => ({ el, owner, claim }), [el, owner])
  const open = Boolean(drawer) || owner !== null
  // 关 = 父组件给的那份收起 + 正文里的行交还抽屉(交还即 onDisplaced,那一行自己关掉,见 contactsDrawer)。
  const close = useCallback(() => { onCloseDrawer?.(); claim(null) }, [onCloseDrawer])
  // Escape / 安卓返回走同一个层栈:抽屉里再开的弹层在它上面,先关的是那一层。
  const isTopLayer = useBackLayer(close, open)
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !isTopLayer()) return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, isTopLayer, close])
  const closeOnBlank = (event: PointerEvent<HTMLDivElement>) => {
    if (open && event.button === 0 && !(event.target as Element).closest(IN_USE)) close()
  }
  return (
    // --contacts-drawer-w: the drawer's one width.
    <div className="relative flex h-full min-w-0 flex-1 overflow-hidden [--contacts-drawer-w:400px]">
      {/* The modal centers this page's content column (desktop-shell.css @@@page-modal). */}
      <Pane paneRole="detail" data-testid={testId} data-contacts-page="">
        <PaneHeader divider atWindowEdge titleLevel="panel" title={title} subtitle={subtitle} actions={actions} />
        <div className="flex-1 overflow-y-auto !px-6 !pb-6" data-contacts-body="" data-directory-scroll="" onPointerDown={closeOnBlank}>
          <div data-contacts-content=""><DrawerContext.Provider value={slot}>{children}</DrawerContext.Provider></div>
        </div>
      </Pane>
      <div ref={setEl} data-testid="contacts-detail-drawer" data-pane-close="" data-drawer="" className={drawerClass}>
        {drawer ? <>{drawer}{onCloseDrawer ? <DrawerBack onBack={onCloseDrawer} /> : null}</> : null}
      </div>
    </div>
  )
}
