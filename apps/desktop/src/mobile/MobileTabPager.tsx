import { useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject, type UIEvent } from 'react'
import type { SidebarTab } from '@gugu/core/shared/enums/sidebarTabModels'
import { TAB_POSITION_VAR, settledTab, tabPosition } from './settledTab'
import { SurfaceShown } from '@/lib/retainedSurface'

// @@@mobile-tab-pager #6730 Native scroll-snap supplies direction, momentum and vertical/nested-scroll priority.
// ❌ #3284 Custom touch tracking waited until release so nothing moved during the drag, then chose the reverse direction.
// Keep the wrappers mounted across the 720px breakpoint; on desktop they use display:contents.
// Both shell sizes use the same wrapper elements so crossing the responsive breakpoint does not remount every page.
const CONTENTS: CSSProperties = { display: 'contents' }
const PAGE: CSSProperties = {
  flex: '0 0 100%',
  minWidth: 0,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  position: 'relative',
  overflow: 'hidden',
  scrollSnapAlign: 'start',
  // 一次甩动最多翻一页。
  scrollSnapStop: 'always',
}

export function MobileTabPager({ mobile, tabs, activeTab, covered = false, swipeable, onSettle, tabBarRef, pages }: {
  mobile: boolean
  /** 这一刻有哪几页、什么顺序(底部 tab 栏按同一份排);桌面壳就是 SIDEBAR_TABS。 */
  tabs: readonly SidebarTab[]
  activeTab: SidebarTab
  /** 手机上有一层推在上面(PhoneLayer):每一页都 inert,停着的那页也摘掉焦点与点击。 */
  covered?: boolean
  /** 只在 tab 的浏览层(底部 tab 栏在的地方)能横滑;钻进全屏子页就锁住。 */
  swipeable: boolean
  onSettle: (tab: SidebarTab) => void
  /** 底部 tab 栏:分页器把连续位置写到它身上(TAB_POSITION_VAR),高亮跟手。 */
  tabBarRef: RefObject<HTMLElement | null>
  pages: Partial<Record<SidebarTab, ReactNode>>
}) {
  const pagerRef = useRef<HTMLDivElement>(null)
  // 点击 tab 即时落位;只有手势横滑才走原生跟手、惯性和吸附。
  useLayoutEffect(() => {
    const pager = pagerRef.current
    if (!mobile || !pager) return
    const index = tabs.indexOf(activeTab)
    pager.scrollTo({ left: index * pager.getBoundingClientRect().width, behavior: 'instant' })
    tabBarRef.current?.style.setProperty(TAB_POSITION_VAR, String(index))
  }, [mobile, tabs, activeTab, tabBarRef])

  // Update highlighting continuously; change the selected tab only at alignment (WebView <114 lacks scrollend).
  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const pager = event.currentTarget
    const width = pager.getBoundingClientRect().width
    const position = tabPosition(pager.scrollLeft, width, tabs.length)
    if (position !== null) tabBarRef.current?.style.setProperty(TAB_POSITION_VAR, String(position))
    const tab = settledTab(pager.scrollLeft, width, tabs)
    if (swipeable && !covered && tab && tab !== activeTab) onSettle(tab)
  }

  return (
    <div
      ref={pagerRef}
      data-mobile-tab-pager={mobile || undefined}
      onScroll={mobile ? handleScroll : undefined}
      style={mobile ? {
        flex: 1,
        minHeight: 0,
        display: 'flex',
        overflowX: swipeable ? 'auto' : 'hidden',
        overflowY: 'hidden',
        scrollSnapType: 'x mandatory',
        // 首尾页拖出界只留本地回弹,❌ 链到页面根上触发浏览器的前进/后退手势。
        overscrollBehaviorX: 'contain',
        scrollbarWidth: 'none',
        // Its pages' own layers stay under the tab bar that follows it in the document (phone-look.css).
        isolation: 'isolate',
      } : CONTENTS}
    >
      {tabs.map((tab) => {
        // A covered or neighboring phone page must suspend its back layer, timers and animation even while its DOM is kept for the swipe.
        const shown = !mobile || (!covered && activeTab === tab)
        return <div key={tab} data-mobile-tab-page={mobile ? tab : undefined} inert={!shown} style={mobile ? PAGE : CONTENTS}>
          <SurfaceShown shown={shown}>{pages[tab]}</SurfaceShown>
        </div>
      })}
    </div>
  )
}
