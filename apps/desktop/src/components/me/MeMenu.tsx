import { useCapability } from '@/lib/installationCapabilities'
import { openTeamPage } from '@/features/team/navigation'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { observer } from 'mobx-react-lite'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { SidebarTab } from '@gugu/core/shared/enums/sidebarTabModels'
import { LOCAL_HOST, useInstalledApps, type InstalledApps, type RailApp } from '../../session/renderer/features/apps/installed-apps'
import { AppConversationUnread } from '../appBundle/AppConversationUnread'
import { appSurfaceStore } from '../../session/renderer/features/apps/app-surface-store'
import { appIsRunning, openApp, openAppInWindow, quitApp, unpinFromDock } from '../../session/renderer/features/apps/app-dock'
import { appState } from '../../session/renderer/lib/stores/app-state'
import { RailAppIcon } from '../RailAppIcon'
import { UpdateBanner } from '../UpdateBanner'
import { AUTOMATION_TEST_IDS, type AutomationTestId } from '../../lib/automationDom'
import { ChevronDown, ChevronRight, Gauge, MessageSquare, Settings, UserRound, Users } from '@/lib/icons'
import { cn } from '@/lib/cn'
import { Menu, MenuItem as DropdownMenuItem, MenuSeparator, menuButtonRowClassName, menuRowIconClassName, menuRowLabelClassName, menuRowTrailingClassName, menuSeparatorClassName, menuSurfaceClassName } from '../ui/Menu'
import { Popover } from '../ui/Popover'
import { Unknown } from '../ui/Unknown'
import { Avatar } from '../Avatar'
import { NameOrNotConnected, NotConnectedDot } from '@/components/connection/LinkDown'
import { useRowContextMenu } from '../../hooks/useRowContextMenu'
import { followLink } from '../../lib/guguLinks'
import { Hint } from '../ui/Tooltip'
import { useTranslation } from 'react-i18next'
import { useHotkeyText } from '@renderer/lib/ui/shortcut'
import { useToast } from '../toastContext'
import { useAuth } from '../../store/auth'
import { useSpendingPower } from '../../lib/billing'
import { menuCredits } from './menuCredits'
import { UI_EVENTS } from '../../lib/uiEvents'
import { readShellSlots } from '../../lib/shellSlots'
import { ME_SLOT_PREFIX } from './MeSlot'
import { useTeamMenuCredits } from '@/features/team/menuCredits'
import '../Sidebar.css'
import './MeMenu.css'

// ─── Icons ────────────────────────────────────────────────────────────────────

// 「App」= App 市场:一格被拎出来、正要拼进去(同 VS Code 活动栏「扩展」入口;那页也是「已安装 + 市场」,#7046)。
// Solar 里搜不到这个字形(puzzle / plugin / extension / block 零命中;widget-add 说的是「添加」这个动作,
// 加号还正好压在更新红点底下),所以与上面几枚一样内联。形取自 lucide `blocks`(ISC),线宽改成 1.5 与 Solar 同族。
function AppsIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2" />
        <rect className="gg-rail-piece" x="14" y="2" width="8" height="8" rx="1" />
      </g>
    </svg>
  )
}

// ─── An icon tile (the old rail's `.ri`) ─────────────────────────────────────

/** The rest of a button's props: a menu Trigger renders a RailItem and hands it its own (ref, handlers, data-popup-open). */
interface RailItemProps extends Omit<React.ComponentPropsWithRef<'button'>, 'title' | 'onClick' | 'onContextMenu' | 'className'> {
  icon: React.ReactNode
  active?: boolean
  onClick?: () => void
  title: string
  badge?: number | null
  /** An App that is running: a dot below its icon, as the macOS dock marks one (#7050). */
  running?: boolean
  onContextMenu?: (event: React.MouseEvent) => void
  /** Its right-click menu is open: it stays lit like under the pointer, so the menu reads as this one's. */
  menuOpen?: boolean
}

function RailItem({
  icon,
  active = false,
  onClick,
  title,
  badge = 0,
  running = false,
  onContextMenu,
  menuOpen = false,
  ...button
}: RailItemProps) {
  return (
    <Hint label={title} side="top" withArrow>
      <ButtonPrimitive
        {...button}
        type="button"
        className="gg-sidebar-item"
        aria-label={title}
        aria-current={active ? 'page' : undefined}
        data-on={active || undefined}
        data-menu-open={menuOpen || undefined}
        onClick={onClick}
        onContextMenu={onContextMenu}
      >
        {icon}
        {badge != null && badge > 0 && (
          <span className="gg-sidebar-badge" aria-hidden="true" />
        )}
        {running && <i className="gg-sidebar-running" aria-hidden="true" />}
      </ButtonPrimitive>
    </Hint>
  )
}

// ─── The Apps in my menu ──────────────────────────────────────────────────────
// The dock's Apps are a row of icons in my menu (界面减法 #51, yangchichi msg:9fa1296d). Desktop only — Apps run in the
// desktop app.

/** Where the session page is: an App's own place lights its icon. */
function sessionPagePlace(): 'tasks' | 'apps' | { app: string } {
  const view = appState.navigation.currentViewId
  if (view === 'apps') return 'apps'
  if (view === 'app') return { app: appState.navigation.viewParamsStore.app?.appId ?? '' }
  return 'tasks'
}

const DockItem = observer(function DockItem({ apps, app, active, onOpen, onOpenInWindow, onUnpin, onQuit }: { apps: InstalledApps; app: RailApp; active: boolean; onOpen: () => void; onOpenInWindow: () => void; onUnpin: () => void; onQuit: () => void }) {
  const { t } = useTranslation('main')
  const { menuPos, onContextMenu, closeMenu } = useRowContextMenu()
  const running = appIsRunning(apps, app.extensionId)
  return (
    <>
      <div data-dock-app={app.extensionId}>
        {apps.manifestFor(app.extensionId)?.contributes.unreadSource
          ? <AppConversationUnread extensionId={app.extensionId}>{unread => <RailItem
              icon={<RailAppIcon app={app} />} active={active} onClick={onOpen} title={app.name}
              badge={unread === true || appSurfaceStore.badgedAnywhere(app.kind) ? 1 : 0}
              running={running} onContextMenu={onContextMenu} menuOpen={menuPos !== null}
            />}</AppConversationUnread>
          : <RailItem icon={<RailAppIcon app={app} />} active={active} onClick={onOpen} title={app.name}
              badge={appSurfaceStore.badgedAnywhere(app.kind) ? 1 : 0}
              running={running} onContextMenu={onContextMenu} menuOpen={menuPos !== null} />}
      </div>
      {menuPos && (
        // 照 macOS 程序坞:没开着有「打开」(开着的那一下点图标就是去它那里),开着的最下面多一个「退出」(#7050)。
        <Menu x={menuPos.x} y={menuPos.y} onClose={closeMenu}>
          {!running && (
            <DropdownMenuItem onClick={() => { onOpen(); closeMenu() }}>{t('shell.appOpen')}</DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => { onOpenInWindow(); closeMenu() }}>{t('shell.appOpenInWindow')}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => { void followLink({ kind: 'app-detail', extensionId: app.extensionId }); closeMenu() }} data-testid="rail-app-settings">{t('shell.appSettings')}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => { onUnpin(); closeMenu() }}>{t('shell.appUnpin')}</DropdownMenuItem>
          {running && <MenuSeparator />}
          {running && (
            <DropdownMenuItem onClick={() => { onQuit(); closeMenu() }}>{t('shell.appQuit')}</DropdownMenuItem>
          )}
        </Menu>
      )}
    </>
  )
})

// ─── My menu ──────────────────────────────────────────────────────────────────

interface MeMenuProps {
  onTabChange: (tab: SidebarTab) => void
  pendingContactsCount: number
}

/** The dock's Apps as a row of icons, under a line that folds them away. */
const MeApps = observer(function MeApps({ showSessions, close }: { showSessions: () => void; close: () => void }) {
  const { t } = useTranslation('main')
  const { toast } = useToast()
  const [folded, setFolded] = useState(false)
  const place = sessionPagePlace()
  const installed = useInstalledApps(LOCAL_HOST)
  const apps = installed.state === 'value' ? installed.value : null
  const docked = apps ? apps.dockedApps : []
  if (!apps || docked.length === 0) return null
  const open = (appId: string) => { showSessions(); openApp(appId); close() }
  const dockFailed = (error: unknown) => { rendererLogger('actions/MeMenu').error({ error }, 'action failed'); toast(t('shell.appDockFailed'), 'error', messageForUser(error)) }
  return (
    <div data-testid={AUTOMATION_TEST_IDS.sidebarDock}>
      <ButtonPrimitive type="button" className={cn('gg-me-row', menuButtonRowClassName)} aria-expanded={!folded} onClick={() => setFolded(!folded)}>
        <span className={menuRowIconClassName} />
        <span className={menuRowLabelClassName}>{t('shell.pinnedApps')}</span>
        <span className={menuRowTrailingClassName}>{folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}</span>
      </ButtonPrimitive>
      {!folded && (
        <div className="gg-me-apps gg-focus-ring-ink">
          {docked.map((app) => (
            <DockItem key={app.extensionId} apps={apps} app={app}
              active={typeof place === 'object' && place.app === app.extensionId}
              onOpen={() => open(app.extensionId)}
              onOpenInWindow={() => openAppInWindow(app.extensionId)}
              onUnpin={() => void unpinFromDock(app.extensionId).catch(dockFailed)}
              onQuit={() => void quitApp(app.extensionId).catch((error) => { rendererLogger('actions/MeMenu').error({ error }, 'action failed'); return toast(t('shell.appQuitFailed'), 'error', messageForUser(error)) })}
            />
          ))}
        </div>
      )}
    </div>
  )
})

function MeRow({ icon, label, keyHint, badge, onClick, testId }: { icon: ReactNode; label: string; keyHint?: ReactNode; badge?: number | null; onClick: () => void; testId?: AutomationTestId | 'sidebar-usage' }) {
  return (
    <ButtonPrimitive type="button" className={cn('gg-me-row', menuButtonRowClassName)} onClick={onClick} data-testid={testId}>
      <span className={menuRowIconClassName}>{icon}</span>
      <span className={menuRowLabelClassName}>{label}</span>
      {badge != null && badge > 0 && <span className="gg-sidebar-badge gg-me-row-badge" aria-hidden="true" />}
      {keyHint && <span className={menuRowTrailingClassName}>{keyHint}</span>}
    </ButtonPrimitive>
  )
}

/**
 * 界面减法 #51: my own avatar at the foot of the sidebar (with my name when it is open) opens my menu — who I am, my
 * credits and the full usage, 联系人, 市场, the dock's Apps, 设置 and, when there is one, the update. It takes every place
 * the far-left rail had; a dot on my avatar says a contact request waits.
 */
const MeButton = observer(function MeButton({ rail, onTabChange, pendingContactsCount }: MeMenuProps & { rail: boolean }) {
  const feedback = useCapability('feedback')
  // Credits exist only where the installation offers billing.
  const billing = useCapability('billing')
  const { t } = useTranslation('main')
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const team = useTeamMenuCredits(open)
  const spending = useSpendingPower(team ? null : user)
  const balance = team ? team.balance : menuCredits(spending)
  // Key hints read the registry (the user's own binding, or none while it is being read) — never a literal.
  const hotkeyText = useHotkeyText()
  const name = user?.nickname ?? ''
  const close = () => setOpen(false)
  const showSessions = () => onTabChange('tasks')
  const face = (size: number) => <Avatar name={name} avatarUrl={user?.avatarUrl} seed={user?.id} size={size} />
  return (<>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Hint label={t('shell.accountMenu')} side={rail ? 'right' : 'top'}>
        <Popover.Trigger type="button" className={cn('gg-me-trigger', rail && 'gg-me-trigger-rail')} aria-label={t('shell.accountMenu')} data-on={open || undefined} data-testid="me-menu-trigger">
          <span className="relative flex">
            {face(36)}
            {pendingContactsCount > 0 && <span className="gg-sidebar-badge gg-me-trigger-badge" aria-hidden="true" />}
            <NotConnectedDot alone={rail} />
          </span>
          {!rail && <NameOrNotConnected name={name} />}
        </Popover.Trigger>
      </Hint>
      <Popover.Portal><Popover.Positioner side="top" align="start" sideOffset={8} collisionPadding={8}>
        {/* @@@me-menu-flat - my menu is a menu (shuxue 12-18, plan A): the menu surface and rows, three groups split by
            the menu's line — who I am and my credits / where to go / feedback and settings. ❌ cards on a grey frame. */}
        <Popover.Popup className={cn(menuSurfaceClassName, 'w-[280px] max-w-[calc(100vw-16px)]')} data-testid="me-menu">
          <div className="gg-me-who">
            {face(36)}
            <div className="min-w-0">
              <div className="gg-me-name">{name}</div>
              {billing && <div className="gg-me-credits">
                {!user ? t('usagePopover.signedOut')
                  : balance === undefined ? <Unknown className="h-4 w-24" />
                    : balance === null ? <span role="status">{t('usagePopover.readFailed')}</span>
                      : `${team?.label ?? t('usagePopover.credits')} ${balance}`}
              </div>}
              {billing && team?.note && <div className="gg-me-credits">{team.note}</div>}
            </div>
          </div>
          {billing && <MeRow icon={<Gauge size={20} />} label={t('shell.usageMenu')} keyHint={<ChevronRight size={14} />} testId="sidebar-usage"
            onClick={() => { close(); if (team) openTeamPage('usage'); else window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'usage' } })) }} />}
          <div className={menuSeparatorClassName} role="separator" />
          {team && <MeRow icon={<Users size={20} />} label={t('team:title')} onClick={() => { close(); openTeamPage() }} />}
          <MeRow icon={<UserRound size={20} />} label={t('shell.contactsMenu')} keyHint={hotkeyText('app.goContacts')} badge={pendingContactsCount}
            testId={AUTOMATION_TEST_IDS.sidebarContactsNav} onClick={() => { close(); onTabChange('contacts') }} />
          <MeRow icon={<AppsIcon />} label={t('shell.apps')} keyHint={<ChevronRight size={14} />}
            testId={AUTOMATION_TEST_IDS.sidebarAppsNav} onClick={() => { close(); showSessions(); appState.navigation.navigate('apps') }} />
          <MeApps showSessions={showSessions} close={close} />
          <div className={menuSeparatorClassName} role="separator" />
          {feedback && <MeRow icon={<MessageSquare size={20} />} label={t('shell.feedback')}
            onClick={() => { close(); window.dispatchEvent(new CustomEvent(UI_EVENTS.sessionpageOpenFeedback)) }} />}
          <MeRow icon={<Settings size={20} />} label={t('shell.settings')} keyHint={hotkeyText('app.settings')}
            testId={AUTOMATION_TEST_IDS.sidebarSettingsNav} onClick={() => { close(); onTabChange('settings') }} />
        </Popover.Popup>
      </Popover.Positioner></Popover.Portal>
    </Popover.Root>
    <UpdateBanner placement="rail" />
  </>)
})

const NO_SLOTS: ReadonlyMap<string, HTMLElement> = new Map()

/** Draws my avatar and its menu into every slot the session page's sidebar leaves for it (MeSlot), in the shell's contexts. */
export function MeHost(props: MeMenuProps) {
  const slots = readShellSlots()
  const entries = useSyncExternalStore(listener => slots?.subscribeSlots(listener) ?? (() => undefined), () => slots?.getSlots() ?? NO_SLOTS)
  return <>{[...entries].map(([key, element]) => key.startsWith(ME_SLOT_PREFIX)
    ? createPortal(<MeButton {...props} rail={slots?.getSlotLabel?.(key) === 'rail'} />, element, key)
    : null)}</>
}
