import { useSettingsSectionsForAccount } from './settings/sectionsForAccount'
import { PasswordSection } from './settings/PasswordSection'
import { lazy, Suspense, useState } from 'react'
import { useAuth } from '../store/auth'
import { membershipSettingsSection } from '../lib/billing/settingsDestination'
import { AboutSection } from './settings/AboutSection'
import { HelpSection } from './settings/HelpSection'
import { AccountSection } from './settings/AccountSection'
import { Button } from './ui/Button'
import { DevicesSection } from './settings/DevicesSection'
import { FileStorageSection } from './settings/FileStorageSection'
import { GeneralSection, NotificationsSection } from './settings/GeneralSection'
import { systemPermissionRows } from '@/lib/devices/systemPermissions'
import { ModelSection } from './settings/ModelSection'
import { UsageSection } from './usage/UsageSection'
import { edition } from '@gugu/edition/renderer'
import { PermissionsSection } from './settings/PermissionsSection'
import { SettingsDetailNavigation, type SettingsDetailState } from './settings/SettingsDetailNavigation'
import { usePanelScroll } from '@/hooks/usePanelScroll'
import { PhoneDeviceActionsPage } from '../mobile/phone-device/PhoneDeviceActionsPage'
import { SettingsNav } from './settings/SettingsNav'
import { SessionSettingsSection } from './sessionpage/SessionSettingsSection'
import { SkinLayerHost } from './sessionpage/skinLayerHost'
import { PAGE_MODAL_FRAME, Sheet } from './ui/Sheet'
import { ModalBack, ModalClose } from './ui/ModalClose'
import { Pane, PaneHeader } from './ui/Pane'
import { useBackLayer } from './ui/sheetStack'
import { platform } from '../platform'
import { AUTOMATION_TEST_IDS } from '../lib/automationDom'
import {
  SETTINGS_SECTIONS,
  SESSION_HOST_SETTINGS_SECTIONS,
  isAssistantSettingsSection,
  type ActiveSection,
} from '@gugu/core/shared/enums/settingsSectionModels'
import { useTranslation } from 'react-i18next'
import { PullToRefresh } from '@/mobile/PullToRefresh'

/**
 * 设置只有一份清单(core 的 SETTINGS_SECTION_GROUPS);哪台宿主显示哪几格只在这一道过滤里定(product spec),
 * ❌ 桌面手机各写一个判断:
 * - 「权限」只在读得到系统权限真值的宿主上(product spec);
 * - 「App」只在手机壳上:那里的 App 由这一页自己的 App 仓管(L9);桌面在最左栏的「App」里管,网页不装 App;
 * - 「这台手机」由原生动作或 Agent 宿主能力开放；平台各自保管动作协议与宿主生命周期;
 * - 会话页那几格只在有会话页宿主的桌面形态上(它们是会话页的组件);手机「我的」不画。
 * - 手机的连接应用入口在市场的连接器页。
 */
const sectionsFor = (mobile: boolean): ActiveSection[] => SETTINGS_SECTIONS.filter(section => {
  switch (section) {
    case 'passwords': return platform.kind === 'electron' && !mobile
    // 手机上通知相关的几项在「通知」页,「本机控制」只在还有别的可管时出现。
    case 'permissions': return platform.kind === 'electron' || platform.capabilities.calendarSettings || systemPermissionRows().length > 0
    case 'notifications': return mobile && platform.kind === 'capacitor' && platform.capabilities.notifications
    case 'apps': return mobile && platform.capabilities.mobileApps
    case 'phone': return platform.capabilities.phoneDevice || platform.capabilities.phoneAgentHost
    case 'connectors': return false
    default: return section !== 'data-import' && !SESSION_HOST_SETTINGS_SECTIONS.includes(section) || (!mobile && platform.capabilities.sessionHost)
  }
})
const MOBILE_SECTIONS_FOR_PLATFORM = sectionsFor(true)
const DESKTOP_SECTIONS_FOR_PLATFORM = sectionsFor(false)
const AVAILABILITY_GATED_SECTIONS: readonly ActiveSection[] = ['data-import', 'apps', 'help', 'subscriptions', 'notifications']
/** 内页自己没有一句话说明的几页:由这里补在最上面(其余各页自己有,❌ 重复)。 */
const DataImportSection = lazy(() => import('./settings/data-import/DesktopDataImportSection').then((module) => ({ default: module.DesktopDataImportSection })))
const PhoneMarketplace = lazy(() => import('../mobile/market/PhoneMarketplace').then((module) => ({ default: module.PhoneMarketplace })))

/**
 * 会话页那几格的浮层(下拉、提示、确认框)落在 SessionSettingsSection 的浮层层里,不在壳的层栈(sheetStack)上:
 * 它们开着时这一下 Esc 归它们,弹窗留着,再按一次才关弹窗。Base UI 关掉的弹层仍挂在 `[hidden]` 下面,所以只算看得见的。
 */
const sessionOverlayOpen = (): boolean =>
  [...document.querySelectorAll('.gg-session-settings-layer [data-open]')].some((el) => !el.closest('[hidden]'))

// ─── SettingsPanel ────────────────────────────────────────────────────────────

export function SettingsPanel({
  mobile = false, inline = false, onClose, initialSection = 'account', section, onSectionChange, pane, onPaneChange,
  appDetail, onHandledAppDetail, addCustomModel, onCustomModelDialogClose, onCreateAgent,
}: {
  addCustomModel?: boolean
  onCustomModelDialogClose?: () => void
  appDetail?: import('@gugu/core/shared/ui/guguLink').ExtensionAppDetailLink
  onHandledAppDetail?: () => void
  onCreateAgent?: () => void
  mobile?: boolean
  // @@@1787 owner:「我的」是底部 tab 之一 → 移动端作 tab 页内联渲染(无 Sheet 壳),nav 层保留底部 tab 栏
  inline?: boolean
  onClose?: () => void
  initialSection?: ActiveSection
  // 弹窗形态由 MainLayout 受控:弹窗开着时别处再要一格(如「任务」里机器选择器的「添加一台机器」→ 设备),
  // 要的就是换到那一格 —— 只在挂载时读一次 initialSection 会把这次请求吞掉。
  section?: ActiveSection
  onSectionChange?: (section: ActiveSection) => void
  // inline 时 nav/detail 由 MainLayout 受控(tab 栏显隐 + 原生返回键都要读它)
  pane?: 'nav' | 'detail'
  onPaneChange?: (pane: 'nav' | 'detail') => void
}) {
  const { user, updateUser, logout } = useAuth()
  const managed = edition.account.useManaged()
  const { t } = useTranslation('main')
  const platformSections = mobile ? MOBILE_SECTIONS_FOR_PLATFORM : DESKTOP_SECTIONS_FOR_PLATFORM
  const sections = useSettingsSectionsForAccount(platformSections, managed, mobile)

  // @@@1507 初始 section 可由调用方指定(如侧栏「额度」直接开到 quota);缺省 account。
  const [internalSection, setInternalSection] = useState<ActiveSection>(initialSection)
  const requestedSection = section ?? internalSection
  const marketConnections = mobile && (requestedSection === 'connectors' || requestedSection === 'channels')
  const destination = managed && requestedSection === 'subscriptions' ? 'account' : marketConnections ? 'apps' : requestedSection
  const unsupportedSection = ((AVAILABILITY_GATED_SECTIONS.includes(destination) || isAssistantSettingsSection(destination)) && !sections.includes(destination))
    || (destination === 'phone' && !platform.capabilities.phoneDevice && !platform.capabilities.phoneAgentHost)
  const activeSection = unsupportedSection ? 'account' : destination
  const setActiveSection = onSectionChange ?? setInternalSection
  const [internalPane, setInternalPane] = useState<'nav' | 'detail'>(mobile ? 'nav' : 'detail')
  const mobilePane = pane ?? internalPane
  const setMobilePane = onPaneChange ?? setInternalPane
  const [marketInstalled, setMarketInstalled] = useState(false)
  const [detailPage, setDetailPage] = useState<SettingsDetailState>(null)
  const [passwordActions, setPasswordActions] = useState<HTMLDivElement | null>(null)
  const [layerHost, setLayerHost] = useState<HTMLDivElement | null>(null)
  const navShown = mobile && mobilePane === 'nav'
  const attachBody = usePanelScroll(navShown ? 'nav' : `${activeSection}:${detailPage?.key ?? ''}`)
  const [parentSection, setParentSection] = useState<ActiveSection | null>(null)
  const back = () => {
    if (detailPage) return detailPage.back()
    if (parentSection) {
      setActiveSection(parentSection)
      setParentSection(null)
    } else setMobilePane('nav')
  }
  useBackLayer(back, mobile && mobilePane === 'detail')

  function renderSection() {
    switch (activeSection) {
      case 'account':  return <AccountSection user={user} updateUser={updateUser} logout={logout} mobile={mobile} />
      case 'general':  return <GeneralSection />
      case 'notifications': return <NotificationsSection />
      case 'data-import': return <Suspense fallback={null}><DataImportSection /></Suspense>
      case 'devices':  return <DevicesSection onUpgrade={() => selectSection(membershipSettingsSection(mobile))} />
      // This is a primary page now; keep its content while opting out of nested-page navigation.
      case 'files':    return <SettingsDetailNavigation.Provider value={null}><FileStorageSection onBack={back} /></SettingsDetailNavigation.Provider>
      case 'model':    return <ModelSection addRequested={addCustomModel} onAddClose={onCustomModelDialogClose} />
      case 'usage':    return <UsageSection />
      case 'about':    return <AboutSection />
      case 'help':     return <HelpSection />
      case 'permissions': return <PermissionsSection />
      case 'passwords': return <PasswordSection actionsHost={mobile ? undefined : passwordActions} />
      case 'apps':     return <Suspense fallback={null}><PhoneMarketplace key={requestedSection}
        initialArea={marketConnections ? 'connectors' : 'agents'} appDetail={appDetail} onHandledAppDetail={onHandledAppDetail}
        onCreateAgent={onCreateAgent} showMarketTabs={!detailPage} installedOpen={marketInstalled} onCloseInstalled={() => setMarketInstalled(false)} /></Suspense>
      case 'phone':    return <PhoneDeviceActionsPage />
      case 'sessions':
      case 'interface':
      case 'resource-monitor':
      case 'browser':
      case 'subscriptions': return <SessionSettingsSection section={activeSection} />
      default:         return null
    }
  }

  const selectSection = (section: ActiveSection) => {
    if (mobile) setParentSection(mobilePane === 'detail' ? activeSection : null)
    setActiveSection(section)
    if (mobile) setMobilePane('detail')
  }

  // 内容区顶部条的标题:与 SettingsNav 里同一个 key 的导航项同一份翻译("账户"/"通用"/…)。
  const sectionTitle = t(activeSection === 'help' ? 'productTour:help.label' : `settings.nav.${activeSection}`)

  const card = (
      <div
        data-settings-modal-card
        data-mobile={mobile ? '' : undefined}
        data-settings-section={activeSection}
        style={{
          position: 'relative',
          display: 'flex',
          flexDirection: mobile ? 'column' : 'row',
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        {(!mobile || mobilePane === 'nav') && (
          // inline(tab 页)时 nav 是顶层页,无出口箭头;仅弹窗形态(有 onClose)才给返回
          <SettingsNav scrollRef={navShown ? attachBody : undefined} activeSection={activeSection} sections={platformSections} mobile={mobile} user={user} onSelect={selectSection} onBack={mobile && onClose ? () => onClose() : undefined} />
        )}
        {(!mobile || mobilePane === 'detail') && (
          <Pane paneRole="detail" mobile={mobile} className="gg-settings-detail" data-testid={mobile ? `phone-settings-${activeSection}` : undefined}>
            {<PaneHeader
              mobile={mobile}
              title={detailPage?.title ?? sectionTitle}
              titleLevel={mobile ? 'panel' : undefined}
              data-phone-header-row={mobile ? "" : undefined}
              leading={mobile || detailPage ? (
                <ModalBack label={t(detailPage || parentSection ? 'settings.back' : 'settings.backToMy')} onBack={back} />
              ) : undefined}
              actions={!mobile ? (
                <>
                {activeSection === 'passwords' && <div ref={setPasswordActions} />}
                {/* @@@1787 owner: ✗ 是桌面弹窗逻辑;移动端出口统一为左上返回箭头(SettingsNav onBack),✗ 只留桌面 */}
                <ModalClose label={t('settings.close')} onClose={() => onClose?.()} />
                </>
              ) : activeSection === 'apps' && !detailPage ? (
                <Button size="sm" variant="ghost" data-phone-header-capsule="" data-testid="phone-market-show-installed" onClick={() => setMarketInstalled(true)}>
                  {t('phoneMarket.installed')}
                </Button>
              ) : undefined}
            />}
            {/* @@@6436 内页排版(桌面与手机的内边距差别也在内)全在 settings/settings.css。 */}
            <div ref={attachBody} className="gg-settings-body window-no-drag-region">
              {mobile ? <PullToRefresh /> : null}
              <SkinLayerHost.Provider value={layerHost}>
                <SettingsDetailNavigation.Provider value={setDetailPage}>{renderSection()}</SettingsDetailNavigation.Provider>
              </SkinLayerHost.Provider>
            </div>
            {/* The body is a query container: popup layers from inside it stand here. */}
            <div ref={setLayerHost} className="contents" />
          </Pane>
        )}
      </div>
  )

  // @@@1787 inline = 移动「我的」tab 页:平铺在 tab pane 里,不上 Sheet(底部 tab 栏由 MainLayout 渲染)
  if (inline) {
    return (
      <div
        data-testid={AUTOMATION_TEST_IDS.settingsPanel}
        aria-label={t('settings.my')}
        style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0, background: mobile ? 'transparent' : 'var(--bg)' }}
      >
        {card}
      </div>
    )
  }

  // 顶层应用模态：Sheet portals 到 document.body，脱离 MainLayout 内 Sidebar/ChatListPanel
  // 的 stacking context，否则被它们内部的 fixed 高 z 弹窗盖住(#1182)。几何见 @@@page-modal-frame。
  return (
    <Sheet
      onClose={() => onClose?.()}
      onEscape={sessionOverlayOpen}
      {...PAGE_MODAL_FRAME}
      testId={AUTOMATION_TEST_IDS.settingsPanel}
      ariaLabel={t('settings.title')}
    >
      {/* 键盘焦点沿用共享 :focus-visible;桌面和手机仍是同一份设置。 */}
      {card}
    </Sheet>
  )
}
