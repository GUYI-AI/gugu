import { ownServerHost } from '@/lib/account/pageSignInServer'
import { useCapability } from '@/lib/installationCapabilities'
import { edition } from '@gugu/edition/renderer'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { observer } from 'mobx-react-lite'
import { Fragment, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { SidebarTab } from '@gugu/core/shared/enums/sidebarTabModels'
import { LOCAL_HOST, useInstalledApps, type InstalledApps, type RailApp } from '../../session/renderer/features/apps/installed-apps'
import { AppConversationUnread } from '../appBundle/AppConversationUnread'
import { appSurfaceStore } from '../../session/renderer/features/apps/app-surface-store'
import { appIsRunning, openApp, openAppInWindow, quitApp, unpinFromDock } from '../../session/renderer/features/apps/app-dock'
import { appState } from '../../session/renderer/lib/stores/app-state'
import { RailAppIcon } from '../RailAppIcon'
import { UpdateBanner } from '../UpdateBanner'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { ArrowLeftRight, Buildings, ChevronDown, ChevronLeft, ChevronRight, Link, LogIn, MessageSquare, Plus, Settings, UserRound, WalletCards } from '@/lib/icons'
import { cn } from '@/lib/cn'
import { Menu, MenuItem as DropdownMenuItem, MenuRowName, MenuSeparator, menuButtonRowClassName, menuRowIconClassName, menuRowLabelClassName, menuRowStateClassName, menuRowTrailingClassName, menuSeparatorClassName, menuSurfaceClassName, searchableMenuClassName } from '../ui/Menu'
import { menuGroupLabel } from '@gugu/session-ui/styles/recipes/menu'
import { Popover } from '../ui/Popover'
import { Unknown } from '../ui/Unknown'
import { Avatar } from '../Avatar'
import { OrganizationMark } from '../OrganizationMark'
import { NameOrNotConnected, NotConnectedDot } from '@/components/connection/LinkDown'
import { useRowContextMenu } from '../../hooks/useRowContextMenu'
import { followLink } from '../../lib/guguLinks'
import { Hint } from '../ui/Tooltip'
import { IconButton } from '../ui/IconButton'
import { useTranslation } from 'react-i18next'
import { useHotkeyText } from '@renderer/lib/ui/shortcut'
import { useToast } from '../toastContext'
import { useAuth } from '../../store/auth'
import { useSpendingPower } from '../../lib/billing'
import { menuCredits, menuCreditsLow } from './menuCredits'
import { UI_EVENTS } from '../../lib/uiEvents'
import { readShellSlots } from '../../lib/shellSlots'
import { ME_SLOT_PREFIX } from './MeSlot'
import type { JoinKind, JoinOptions, ManagedMenu } from '@gugu/edition-api/contract/renderer'
import { spaces, useSpaces, type Space } from '@/features/accounts/spaces'
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider'
import { MeSpaceDialogs, type SpaceDialog } from './MeSpaceDialogs'
import { useDescribeShownSpace, useOtherSpaces, useSpaceSwitch } from './spaceRowHooks'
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

/** The dock's Apps as icons under the word 市场, seven to a line, no title line above them (shuxue 12-18). */
const MeApps = observer(function MeApps({ showSessions, close }: { showSessions: () => void; close: () => void }) {
  const { t } = useTranslation('main')
  const { toast } = useToast()
  const place = sessionPagePlace()
  const installed = useInstalledApps(LOCAL_HOST)
  const apps = installed.state === 'value' ? installed.value : null
  const docked = apps ? apps.dockedApps : []
  if (!apps || docked.length === 0) return null
  const open = (appId: string) => { showSessions(); openApp(appId); close() }
  const dockFailed = (error: unknown) => { rendererLogger('actions/MeMenu').error({ error }, 'action failed'); toast(t('shell.appDockFailed'), 'error', messageForUser(error)) }
  return (
    <div data-testid={AUTOMATION_TEST_IDS.sidebarDock}>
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
    </div>
  )
})

interface MeRowProps extends Omit<React.ComponentPropsWithRef<'button'>, 'className'> {
  icon: ReactNode
  label: string
  /** The label's state in a word, right after it (需要重新登录, an email). */
  state?: string | null
  badge?: number | null
  trailing?: ReactNode
}

/** One row of my menu: one line, whatever it says about itself at its far side. */
function MeRow({ icon, label, state, badge, trailing, ...button }: MeRowProps) {
  return (
    <ButtonPrimitive type="button" {...button} className={cn('gg-me-row', menuButtonRowClassName)}>
      <span className={menuRowIconClassName}>{icon}</span>
      <span className={menuRowLabelClassName}>
        <MenuRowName state={state && <span className={menuRowStateClassName}>{state}</span>}>{label}</MenuRowName>
      </span>
      {badge != null && badge > 0 && <span className="gg-sidebar-badge gg-me-row-badge" aria-hidden="true" />}
      {trailing && <span className={menuRowTrailingClassName}>{trailing}</span>}
    </ButtonPrimitive>
  )
}

/** Every row draws only what that account's page supplied, even while a different account is shown. */
export function SpaceMark({ space }: { space: Space }) {
  if (space.kind === 'organization') return <OrganizationMark name={space.name ?? space.email ?? ''} logo={space.logo} logoDark={space.logoDark} />
  return <span className="flex" aria-hidden="true"><Avatar name="" seed={space.accountId} avatarUrl={space.avatarUrl} isAgent={false} size={28} /></span>
}

/**
 * @@@me-spaces - the other accounts signed in on this computer, in my menu (accounts in their own processes; shuxue
 * msg:7735419f, the plain switcher): the ones a click switches to, as the menu's last group, next to my avatar
 * (msg:1dd21c22); one row each, personal first. ❌ A row for the account shown (msg:a8284c0e): 「个人」 is there only
 * while an organization is shown, to go back. ❌ 「团队」 beside an organization's name: its mark says it. A personal
 * account shows its own picture. One this computer can no longer sign in is faded and says so — a click signs it in again. Create
 * or join a team is the group's 「+」; with no other account its row stands alone in the group's place (shuxue 12-28).
 */
export function MeSpaces({ shownId, onSwitch, onSignInAgain, onCreateOrJoin }: { shownId: string | null; onSwitch: (space: Space, reviewed?: number | null) => void; onSignInAgain: (space: Space) => void; onCreateOrJoin: () => void }) {
  const joinOptions = edition.me.useJoinOptions()
  const { t } = useTranslation('main')
  const rows = useOtherSpaces(shownId)
  const Group = edition.account.useManaged() && edition.me.SpaceGroup
  const add = joinOptions && <Hint label={joinOptions.label} side="top">
    <IconButton aria-label={joinOptions.label} onClick={onCreateOrJoin} data-testid="me-space-create-or-join"><Plus /></IconButton>
  </Hint>
  const items = rows.map(({ space, title, subtitle, elsewhere }) => ({
    id: space.accountId, title,
    row: (onClick: () => void) => <MeRow key={space.accountId} data-testid="me-space"
      data-account={space.accountId} data-signed-out={space.signedOut || undefined}
      icon={<SpaceMark space={space} />} title={title} label={title} state={space.signedOut || elsewhere || space.kind === 'personal' ? subtitle : null}
      onClick={onClick} />,
    select: (reviewed?: number | null) => {
      if (space.signedOut && !elsewhere) onSignInAgain(space)
      else if (reviewed === undefined) onSwitch(space)
      else onSwitch(space, reviewed)
    },
  }))
  return <div role="group" aria-label={t('shell.spaceList')} data-testid="me-spaces">
    {Group ? <Group key={shownId} add={add} phone={false} rows={items}
      trigger={(open, toggle) => <MeRow icon={<ArrowLeftRight size={22} />} label={t('shell.spaceSwitch')} aria-expanded={open}
        trailing={open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} onClick={toggle} />}
      busyCount={async () => ownServerHost()?.busyAgents?.() ?? null} /> : <>
      <div className="gg-me-spaces-head"><span className={menuGroupLabel}>{t('shell.spaceSwitch')}</span>{add}</div>
      {items.map(item => item.row(() => item.select()))}
    </>}
  </div>
}

/** The create-or-join row's second level, in place in my menu: back, then what the edition offers. */
export function MeCreateOrJoin({ options, onBack, onPick }: { options: JoinOptions; onBack: () => void; onPick: (kind: JoinKind) => void }) {
  const row = (icon: ReactNode, title: string, subtitle: string, onClick: () => void, testId: string) =>
    <ButtonPrimitive type="button" className={cn('gg-me-row', menuButtonRowClassName)} onClick={onClick} data-testid={testId}>
      <span className={menuRowIconClassName}>{icon}</span>
      <span className={cn(menuRowLabelClassName, 'gg-me-two-lines')}><span>{title}</span><span className="gg-me-hint">{subtitle}</span></span>
      <span className={menuRowTrailingClassName}><ChevronRight size={14} /></span>
    </ButtonPrimitive>
  return <div data-testid="me-create-or-join">
    <ButtonPrimitive type="button" className={cn('gg-me-row', menuButtonRowClassName)} onClick={onBack} data-testid="me-create-or-join-back">
      <span className={menuRowIconClassName}><ChevronLeft size={22} /></span>
      <span className={cn(menuRowLabelClassName, 'gg-me-name')}>{options.label}</span>
    </ButtonPrimitive>
    <div className={menuSeparatorClassName} role="separator" />
    {options.rows.map(({ kind, title, subtitle }) => <Fragment key={kind}>
      {row(kind === 'create' ? <Plus size={22} /> : kind === 'enter' ? <LogIn size={22} /> : <Link size={22} />, title, subtitle, () => onPick(kind), `me-space-${kind}`)}
    </Fragment>)}
  </div>
}

/** ⌘⇧O opens my menu; ⌘⌥1…9 show the account in that place of its list (personal first). Bound once, by the first menu. */
function useSpaceCommands(open: () => void, switchTo: (space: Space) => void) {
  useCommandProvider({
    scopeId: 'app',
    surface: 'shell',
    getCommands: () => [
      { id: 'account.openMenu', execute: open },
      ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map(n => ({ id: `account.switch${n}` as const, execute: () => {
        const space = spaces.getSnapshot()[n - 1]
        if (space) switchTo(space)
      } })),
    ],
  })
}

/**
 * What can be spent, at the top of my menu (the organization's when one is shown), opening 用量. shuxue msg:a8284c0e: my
 * avatar shows once, at the foot of the sidebar; ❌ my avatar and name again at the top of the menu.
 */
function MeUsage({ signedIn, balance, low, managed, onClick }: {
  signedIn: boolean; balance: string | null | undefined; low: boolean; managed: ManagedMenu | null; onClick: () => void
}) {
  const { t } = useTranslation('main')
  const failed = signedIn && balance === null
  const row = <MeRow icon={<WalletCards size={22} />} data-testid="sidebar-usage" onClick={onClick}
    label={signedIn ? managed?.label ?? t('usagePopover.credits') : t('shell.usageMenu')}
    trailing={<span className="gg-me-credits" data-low={low || undefined}>
      {!signedIn ? t('usagePopover.signedOut')
        : balance === undefined ? <Unknown className="w-20" />
          : failed ? <span role="status"><span aria-hidden="true">{t('usagePopover.readFailedShort')}</span><span className="sr-only">{t('usagePopover.readFailed')}</span></span>
            : low ? t('usagePopover.low', { credits: balance }) : balance}
    </span>} />
  return <>
    {failed ? <Hint label={t('usagePopover.readFailed')} side="top">{row}</Hint> : row}
    {managed?.note && <div className="gg-me-note">{managed.note}</div>}
  </>
}

/**
 * Whether other accounts are signed in here. shuxue msg:1dd21c22: with one, the others are a group at the menu's foot,
 * next to my avatar; with none, the create-or-join row is what stands there.
 */
function useHasOtherSpaces(shownId: string | null): boolean {
  return useSpaces(shownId).some(space => space.accountId !== shownId)
}

/** My avatar at the foot of the sidebar (my name beside it unless on the rail), with a dot when something waits. */
function MeTrigger({ rail, open, face, name, dot }: { rail: boolean; open: boolean; face: ReactNode; name: string; dot: boolean }) {
  const { t } = useTranslation('main')
  return (
    <Hint label={t('shell.accountMenu')} side={rail ? 'right' : 'top'}>
      <Popover.Trigger type="button" className={cn('gg-me-trigger', rail && 'gg-me-trigger-rail')} aria-label={t('shell.accountMenu')} data-on={open || undefined} data-testid="me-menu-trigger">
        <span className="relative flex">
          {face}
          {dot && <span className="gg-sidebar-badge gg-me-trigger-badge" aria-hidden="true" />}
          <NotConnectedDot alone={rail} />
        </span>
        {!rail && <NameOrNotConnected name={name} />}
      </Popover.Trigger>
    </Hint>
  )
}

/**
 * @@@me-head-focus - my menu scrolls under its pinned head, so a row the keyboard brings into view must stop below it: the
 * menu keeps the head's own height clear, whatever the head holds (an organization's note is a line more).
 */
function keepClearOfHead(head: HTMLDivElement) {
  const menu = head.parentElement!
  const observer = new ResizeObserver(() => { menu.style.scrollPaddingTop = `${head.offsetHeight}px` })
  observer.observe(head)
  return () => { observer.disconnect(); menu.style.scrollPaddingTop = '' }
}

/**
 * The rows of my menu (shuxue 12-26 msg:79c7f584, the short list): one line each, what is opened most nearest my avatar.
 * Only credits and settings stay pinned so the other rows have room to scroll in short windows.
 */
function MeMenuRows({ onTabChange, pendingContactsCount, billing, feedback, managed, balance, low, joinOptions, switcher, others, close, onCreateOrJoin, onSwitch, onSignInAgain }: MeMenuProps & {
  billing: boolean; feedback: boolean; managed: ManagedMenu | null; balance: string | null | undefined; low: boolean; joinOptions: JoinOptions | null
  switcher: boolean; others: boolean; close: () => void; onCreateOrJoin: () => void; onSwitch: (space: Space, reviewed?: number | null) => void; onSignInAgain: (space: Space) => void
}) {
  const { t } = useTranslation('main')
  const { user } = useAuth()
  // Key hints read the registry (the user's own binding, or none while it is being read) — never a literal.
  const hotkeyText = useHotkeyText()
  const showSessions = () => onTabChange('tasks')
  const accounts = !switcher ? null
    : others ? <MeSpaces shownId={user?.id ?? null} onSwitch={onSwitch} onSignInAgain={onSignInAgain} onCreateOrJoin={onCreateOrJoin} />
      : joinOptions && <MeRow icon={<Plus size={22} />} label={joinOptions.label} trailing={<ChevronRight size={14} />} data-testid="me-space-create-or-join" onClick={onCreateOrJoin} />
  return (<>
    <div ref={keepClearOfHead} className="gg-me-head">
      {billing && <MeUsage signedIn={!!user} balance={balance} low={low} managed={managed}
        onClick={() => { close(); if (managed) managed.openUsage(); else window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'usage' } })) }} />}
      <MeRow icon={<Settings size={22} />} label={t('shell.settings')}
        data-testid={AUTOMATION_TEST_IDS.sidebarSettingsNav} onClick={() => { close(); onTabChange('settings') }} />
    </div>
    {feedback && <MeRow icon={<MessageSquare size={22} />} label={t('shell.feedbackShort')} aria-label={t('shell.feedback')} data-testid="me-feedback"
      onClick={() => { close(); window.dispatchEvent(new CustomEvent(UI_EVENTS.sessionpageOpenFeedback)) }} />}
    <MeRow icon={<UserRound size={22} />} label={t('shell.contactsMenu')} trailing={hotkeyText('app.goContacts')} badge={pendingContactsCount}
      data-testid={AUTOMATION_TEST_IDS.sidebarContactsNav} onClick={() => { close(); onTabChange('contacts') }} />
    <MeRow icon={<AppsIcon />} label={t('shell.apps')}
      data-testid={AUTOMATION_TEST_IDS.sidebarAppsNav} onClick={() => { close(); showSessions(); appState.navigation.navigate('apps') }} />
    <MeApps showSessions={showSessions} close={close} />
    {accounts && <>
      <div className={menuSeparatorClassName} role="separator" />
      {accounts}
    </>}
  </>)
}

/**
 * 界面减法 #51: my own avatar at the foot of the sidebar (with my name when it is open) opens my menu — my
 * credits and the full usage, 联系人, 市场, the dock's Apps, 设置 and, when there is one, the update. It takes every place
 * the far-left rail had; a dot on my avatar says a contact request waits.
 */
const MeButton = observer(function MeButton({ rail, primary, onTabChange, pendingContactsCount }: MeMenuProps & { rail: boolean; primary: boolean }) {
  const feedback = useCapability('feedback')
  // Credits exist only where the installation offers billing.
  const billing = useCapability('billing')
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const managed = edition.me.useMenu(open)
  const spending = useSpendingPower(managed ? null : user)
  const balance = managed ? managed.balance : menuCredits(spending)
  const low = !managed && menuCreditsLow(spending)
  const joinOptions = edition.me.useJoinOptions()
  const name = user?.nickname ?? ''
  const close = () => setMenuOpen(false)
  const face = (size: number) => <Avatar name={name} avatarUrl={user?.avatarUrl} seed={user?.id} size={size} />
  // The plain switcher (accounts in their own processes only): my spaces, and the create-or-join row's second level in place.
  const switcher = spaces.available()
  const [level, setLevel] = useState<'menu' | 'create-or-join'>('menu')
  const [dialog, setDialog] = useState<SpaceDialog | null>(null)
  const shownId = switcher ? user?.id ?? null : null
  const others = useHasOtherSpaces(shownId)
  const createOrJoin = () => setLevel('create-or-join')
  useDescribeShownSpace(shownId)
  const setMenuOpen = (next: boolean) => { setOpen(next); if (!next) setLevel('menu') }
  const switchSpace = useSpaceSwitch(space => setDialog({ kind: 'sign-in', space }))
  const switchTo = (space: Space, reviewed?: number | null) => { setMenuOpen(false); switchSpace(space, reviewed) }
  return (<>
    {switcher && primary && <MeSpaceCommandsBinding open={() => setOpen(true)} switchTo={switchTo} />}
    <Popover.Root open={open} onOpenChange={setMenuOpen}>
      <MeTrigger rail={rail} open={open} face={face(40)} name={name} dot={pendingContactsCount > 0} />
      <Popover.Portal><Popover.Positioner side="top" align="start" sideOffset={8} collisionPadding={8}>
        {/* @@@me-menu-flat - my menu is a menu (shuxue 12-18, plan A): the menu's surface, rows and long-list cap. ❌ cards on
            a grey frame. */}
        <Popover.Popup className={cn(menuSurfaceClassName, searchableMenuClassName, 'w-[280px] max-w-[calc(100vw-16px)]')} data-testid="me-menu">
          {level === 'create-or-join' && joinOptions ? <MeCreateOrJoin options={joinOptions} onBack={() => setLevel('menu')}
            onPick={kind => { close(); setDialog({ kind }) }} />
            : <MeMenuRows onTabChange={onTabChange} pendingContactsCount={pendingContactsCount} billing={billing} feedback={feedback}
              managed={managed} balance={balance} low={low} joinOptions={joinOptions} switcher={switcher} others={others} close={close}
              onCreateOrJoin={createOrJoin} onSwitch={switchTo} onSignInAgain={space => { close(); setDialog({ kind: 'sign-in', space }) }} />}
        </Popover.Popup>
      </Popover.Positioner></Popover.Portal>
    </Popover.Root>
    {/* The organization's page opens from its own icon at the foot, in the row when open and above my avatar on the rail. */}
    {managed && <Hint label={managed.entry.label} side={rail ? 'right' : 'top'}>
      <IconButton size="md" tone="strong" className="!size-7" aria-label={managed.entry.label} onClick={managed.entry.open} data-testid="sidebar-organization" data-sidebar-foot-rider="">
        {managed.entry.icon ?? <Buildings />}
      </IconButton>
    </Hint>}
    <UpdateBanner placement="rail" />
    {dialog && <MeSpaceDialogs dialog={dialog} onClose={() => setDialog(null)} />}
  </>)
})

/** The space commands, bound by the first of my menus only (a second slot would bind them twice). */
function MeSpaceCommandsBinding({ open, switchTo }: { open: () => void; switchTo: (space: Space) => void }) {
  useSpaceCommands(open, switchTo)
  return null
}

const NO_SLOTS: ReadonlyMap<string, HTMLElement> = new Map()

/** Draws my avatar and its menu into every slot the session page's sidebar leaves for it (MeSlot), in the shell's contexts. */
export function MeHost(props: MeMenuProps) {
  const slots = readShellSlots()
  const entries = useSyncExternalStore(listener => slots?.subscribeSlots(listener) ?? (() => undefined), () => slots?.getSlots() ?? NO_SLOTS)
  const mine = [...entries].filter(([key]) => key.startsWith(ME_SLOT_PREFIX))
  return <>{mine.map(([key, element], index) =>
    createPortal(<MeButton {...props} rail={slots?.getSlotLabel?.(key) === 'rail'} primary={index === 0} />, element, key))}</>
}
