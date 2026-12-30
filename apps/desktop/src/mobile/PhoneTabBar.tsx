import { useContext, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { SidebarTab } from '@gugu/core/shared/enums/sidebarTabModels'
import { Button } from '@/components/ui/Button'
import { Buildings, MessageCircle, User, Users } from '@/lib/icons'
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom'
import type { usePhoneTeamEntry } from './phoneTeamTab'
import { tabItemStyle } from './settledTab'
import { PhoneViewportContext, type PhoneViewport } from './usePhoneViewport'

const anchorStyle = (height: number, index: number): CSSProperties => ({ '--phone-nav-viewport-height': `${height}px`, '--phone-nav-selected-index': index }) as CSSProperties

/** 编辑时保持原布局锚点，让缩小的可视区/系统键盘盖住底栏；焦点本身不隐藏底栏。 */
function useNavHeight(viewport: PhoneViewport): number {
  const [height, setHeight] = useState(window.innerHeight)
  const width = useRef(window.innerWidth)
  useLayoutEffect(() => {
    const rotated = width.current !== window.innerWidth
    width.current = window.innerWidth
    if (rotated || (!viewport.inputFocused && viewport.keyboardVisible !== true)) setHeight(window.innerHeight)
  }, [viewport.viewportHeight, viewport.inputFocused, viewport.keyboardVisible])
  return height
}

export function PhoneTabBar({ activeTab, onTabChange, pendingContactsCount, barRef, tabs, team = null, covered = false, viewport: suppliedViewport }: {
  activeTab: SidebarTab
  onTabChange: (tab: SidebarTab) => void
  pendingContactsCount: number
  barRef: RefObject<HTMLElement | null>
  tabs: readonly SidebarTab[]
  /** What the organization's tab says, when `tabs` has one. */
  team?: ReturnType<typeof usePhoneTeamEntry>
  /** An open conversation lies over the list and this bar: it stays mounted underneath and takes no input. */
  covered?: boolean
  viewport?: PhoneViewport
}) {
  const shellViewport = useContext(PhoneViewportContext)
  const viewport = suppliedViewport ?? shellViewport
  if (!viewport) throw new Error('Phone navigation requires its shell viewport')
  const { t } = useTranslation('main')
  const height = useNavHeight(viewport)
  // Colours follow the pager position every frame (settledTab.ts): Button's colour transition would lag a swipe and fade a tap.
  const entries = {
    chats: { label: t('shell.messagesMobile'), icon: <MessageCircle />, testId: AUTOMATION_TEST_IDS.mobileMessagesNav },
    settings: { label: t('shell.my'), icon: <User />, testId: AUTOMATION_TEST_IDS.mobileProfileNav },
    contacts: { label: t('shell.partnersMobile'), icon: <Users />, testId: AUTOMATION_TEST_IDS.mobileContactsNav },
    team: { label: team?.label ?? '', icon: <Buildings />, testId: AUTOMATION_TEST_IDS.mobileTeamNav },
  }
  const badges: Partial<Record<SidebarTab, number>> = { contacts: pendingContactsCount, team: team?.pending ?? 0 }
  return (
    <nav ref={barRef} data-phone-tabbar="" className="gg-phone-nav" inert={covered} style={anchorStyle(height, tabs.indexOf(activeTab))}>
      <div className="gg-phone-nav-destinations" data-count={tabs.length}>
        {tabs.map((tab, index) => {
          const item = tab === 'chats' || tab === 'contacts' || tab === 'team' || tab === 'settings' ? entries[tab] : null
          if (!item) return null
          const badge = badges[tab] ?? 0
          return <Button key={tab} variant="ghost" className="gg-phone-nav-item !transition-none" aria-label={item.label} aria-current={tab === activeTab ? 'page' : undefined} data-testid={item.testId} onClick={() => onTabChange(tab)} style={tabItemStyle(index, tabs.indexOf(activeTab), 'var(--fg)', 'var(--phone-nav-idle)')}>
            <span className="gg-phone-nav-icon">{item.icon}</span>
            {badge > 0 ? <span className="gg-phone-nav-badge">{badge > 99 ? '99+' : badge}</span> : null}
            <span className="gg-phone-nav-label">{item.label}</span>
          </Button>
        })}
      </div>
    </nav>
  )
}
