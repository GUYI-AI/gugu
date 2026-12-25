import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { useMobileShell } from '@/hooks/useMobileShell'
import { observer } from 'mobx-react-lite'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { Button } from '@/components/ui/Button'
import { ListRowContent } from '@/components/ui/ListRow'
import { IconButton } from '@/components/ui/IconButton'
import { ChevronDown, ChevronUp, MoreHorizontal, Settings } from '@/lib/icons'
import { Sheet } from '@/components/ui/Sheet'
import { confirmArchive } from '@/session/renderer/features/sessions/archive-session-flow'
import { sessionMenu, type SessionMenuAction } from '@renderer/lib/session-menu'
import { MenuTableItems } from '@/components/MenuTableItems'
import { isImeComposing } from '@/lib/ime'
import { UI_EVENTS } from '@/lib/uiEvents'

const PHONE_MENU_ACTIONS: ReadonlySet<SessionMenuAction> = new Set(['pin', 'rename', 'archive'])
import { DropdownMenu, MenuItem, MenuSeparator } from '@/components/ui/Menu'
import { useToast } from '@/components/toastContext'
import { Field } from '@/components/ui/Field'
import { formatRelativeTime } from '@/i18n/format'
import { SessionAvatar } from './StatusGlyph'
import { ScheduleMetaPart } from './schedule-meta'
import { useShownAgentStatus } from '@/components/chat/useAgentsOnCloudComputer'
import { sessionPresentation } from '@/lib/agent-wait/watch-status'
import { cancelPhoneSessionTurn, updateSession } from './sessionpage-rpc'
import { rowOpens } from '@/session/renderer/lib/remote-sessions/session-directory'
import { useLongPress } from '@/hooks/useLongPress'
import './session-flow-catalog'

/*
 * 「项目」页(ProjectsPage)用的会话行与管理动作。这里原来是「一台机器的会话页」:#7199 起手机底栏那一格按项目列、
 * 机器成了属性,那张按机器分的页与它的路由一起删了,行与抽屉留在这儿只有一份。
 */

/**
 * 会话的管理动作(owner 2026-09-15:「会话的删除等管理功能也得加上来」):置顶、改名、归档 —— 桌面侧栏同三条。
 * 收起会话只有归档(#6949,owner 2026-10-06):与桌面、agent 的 `session_archive` 同一个动作,在桌面的会话历史里
 * 恢复得回来,所以 ❌ 再摆删除。贴着那一行 / 那颗钮的 ⋯ 弹出(owner 10-26 v7.12:❌ 底部抽屉);
 * 改名要打字,换成一张只有输入框的面板。做不成就把机器端的原话摆出来,❌ 悄悄没了。
 * 一页一个菜单:每颗 ⋯ 是它的 Trigger(payload = 那条会话),再点同一颗就关、点另一行的就挪过去;长按 / 右键一行
 * 等于按那一行的 ⋯(owner 11-09:手机上「点一下再点一下,它不会消失」)。
 */
export interface SessionMenuTarget { deviceId: string; session: SessionpageSessionSummary; phoneHost: boolean }
type SessionMenuHandle = ReturnType<typeof DropdownMenu.createHandle<SessionMenuTarget>>

/** 一颗会话 ⋯:`SessionActions` 那个菜单的 Trigger。 */
export function SessionMenuButton({ menu, target, id, size, className, testId }: { menu: SessionMenuHandle; target: SessionMenuTarget; id?: string; size: 'md' | 'lg'; className?: string; testId: string }) {
  const { t } = useTranslation('main')
  return <DropdownMenu.Trigger handle={menu} payload={target} id={id}
    render={<IconButton size={size} className={className} aria-label={t('agentWatch.sessions.menu')} data-testid={testId}><MoreHorizontal /></IconButton>} />
}

export function SessionActions({
  menu,
  onArchived,
  appItems,
  canManage = true,
  settingsAgentId,
}: {
  menu: SessionMenuHandle
  onArchived?: () => void
  appItems?: ReactNode
  canManage?: boolean
  /** 「智能体设置」 heads the menu for this agent (an agent of mine): the same settings modal as desktop's details page. */
  settingsAgentId?: string | null
}) {
  const { t } = useTranslation('main')
  const { toast } = useToast()
  const mobile = useMobileShell()
  const [renaming, setRenaming] = useState<{ deviceId: string; session: SessionpageSessionSummary } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const reason = (err: unknown): string => err instanceof Error ? err.message : String(err)
  const failed = (err: unknown): void => toast(t('agentWatch.sessions.actionFailed'), 'error', reason(err))
  const update = (target: { deviceId: string; session: SessionpageSessionSummary }, patch: { pinned?: boolean; archived?: true; removeSocialIdentity?: boolean }): void => {
    updateSession(target.deviceId, { conversationId: target.session.conversationId, ...patch })
      .then((next) => { if (next.archived) onArchived?.() })
      .catch(failed)
  }
  // The session menu: the one table (session/renderer/lib/session-menu.ts) the desktop tab and rows draw from.
  const phoneMenuRun = (target: { deviceId: string; session: SessionpageSessionSummary }): Partial<Record<SessionMenuAction, () => void>> => ({
    pin: () => update(target, { pinned: !target.session.isPinned }),
    rename: () => { setDraftTitle(target.session.title); setError(null); setRenaming(target) },
    archive: () => confirmArchive({
      childCount: 0,
      proceed: (_withChildren, removeSocialIdentity) => update(target, { archived: true, removeSocialIdentity }),
    }),
  })
  const rename = (): void => {
    if (!renaming) return
    setBusy(true)
    setError(null)
    updateSession(renaming.deviceId, { conversationId: renaming.session.conversationId, title: draftTitle })
      .then(() => setRenaming(null))
      .catch((err: unknown) => setError(reason(err)))
      .finally(() => setBusy(false))
  }
  return (
    <>
      <DropdownMenu.Root handle={menu} modal={false}>
        {({ payload: target }) => target ? (
          <DropdownMenu.Content aria-label={target.session.title}>
            {settingsAgentId ? <>
              <MenuItem icon={<Settings size={15} />} data-testid="agent-watch-session-agent-settings"
                onClick={() => window.dispatchEvent(new CustomEvent(UI_EVENTS.openAgentSettings, { detail: { agentUserId: settingsAgentId } }))}>
                {t('agentWatch.sessions.agentSettings')}
              </MenuItem>
              {appItems || canManage ? <MenuSeparator /> : null}
            </> : null}
            {appItems}
            {appItems && canManage ? <MenuSeparator /> : null}
            {canManage && (target.phoneHost ? (
              <MenuItem data-testid="agent-watch-session-stop" onClick={() => { void cancelPhoneSessionTurn(target.deviceId, target.session.conversationId).catch(failed) }}>
                {t('agentWatch.sessions.stop')}
              </MenuItem>
            ) : <MenuTableItems testIdPrefix="agent-watch-session" onAction={(id) => phoneMenuRun(target)[id]!()}
              items={sessionMenu('phone', { pinned: target.session.isPinned === true, sidebarPin: null }, PHONE_MENU_ACTIONS)} />)}
          </DropdownMenu.Content>
        ) : null}
      </DropdownMenu.Root>
      <Sheet open={renaming !== null} onClose={busy ? () => undefined : () => setRenaming(null)} mobileFitContent testId="agent-watch-session-rename-sheet" ariaLabel={t('agentWatch.sessions.rename')}>
        {mobile && renaming && <PhoneBottomSheetHeader title={t('agentWatch.sessions.rename')} disabled={busy} onClose={() => setRenaming(null)} />}
        {renaming ? <div className="gg-aw gg-aw-sheet gg-aw-actions">
          <div className="gg-aw-actions-title">{renaming.session.title}</div>
          {error ? <div className="gg-aw-actions-error" data-testid="agent-watch-session-action-error">{error}</div> : null}
          <Field.Root className="gg-aw-actions-field">
            <Field.Input
              value={draftTitle}
              autoFocus
              maxLength={120}
              data-testid="agent-watch-session-rename-input"
              onChange={(e: { target: { value: string } }) => setDraftTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !isImeComposing(e) && draftTitle.trim()) rename() }}
            />
          </Field.Root>
          <Button variant="primary" size="lg" className="gg-aw-actions-item" disabled={busy || !draftTitle.trim() || draftTitle.trim() === renaming.session.title} data-testid="agent-watch-session-rename-save" onClick={rename}>
            {t('agentWatch.sessions.renameSave')}
          </Button>
          <Button variant="secondary" size="lg" className="gg-aw-actions-item" disabled={busy} onClick={() => setRenaming(null)}>
            {t('agentWatch.sessions.cancel')}
          </Button>
        </div> : null}
      </Sheet>
    </>
  )
}

/**
 * 一行会话。形制照抄 orca 手机端的 `WorktreeListRow`：
 * 左边一个只表状态的小点，右边两行文字（标题 / 元信息），**没有** chevron，
 * 也没有那个不带任何信息的空气泡图标 —— owner 2026-09-06 圈的就是这两样。
 *
 * 状态词与会话页、聊天同一张表(common:agentStatus.*:运行中 / 后台运行中 / 等你批准… / 出错了 / 做完了 / 空闲);
 * 宿主报上来的是词表里的英文(working / needs_user …),❌ 不许把它原样印到中文界面上。
 */
export const SessionRow = observer(function SessionRow({
  session,
  tags,
  depth,
  childCount,
  childrenOpen,
  onToggleChildren,
  onOpen,
  menu,
  statusAvailable,
  phoneHost = false,
  rootAvatarSize = 40,
}: {
  session: SessionpageSessionSummary
  /**
   * 行上的标记(各自一小段):挂在父会话下却在别的机器上时那台机器的名字、同一台别的项目时那个项目的名字;
   * 置顶 / 个人助理那两格里的行没有分区页头可看,标自己的项目与机器;个人助理派的标「由它发起」。
   */
  tags?: readonly string[] | undefined
  /** 在父子树里的深度(子会话缩进);`parentConversationId` 缺席 = 不知道,当根画。 */
  depth: number
  childCount: number
  childrenOpen: boolean
  onToggleChildren: () => void
  onOpen: (session: SessionpageSessionSummary) => void
  /** 管理动作入口(行尾「…」;长按 / 右键这一行 = 按它)。机器离线时不给:删除要机器端执行,离线只会等到超时。 */
  menu?: { handle: SessionMenuHandle; target: SessionMenuTarget } | undefined
  statusAvailable?: boolean | undefined
  phoneHost?: boolean
  rootAvatarSize?: number
}) {
  const { t } = useTranslation('main')
  const { t: tFlow } = useTranslation('mobileTaskFlow')
  const identity = useAvatarIdentity(session.agent?.userId ?? '')
  const shownName = useShownAgentName({ name: session.title, createdAt: identity?.created_at ?? undefined })
  const shownStatus = useShownAgentStatus()
  const presentation = shownStatus.presentation(session.agent?.userId, sessionPresentation(session, statusAvailable ?? session.supported))
  const menuTriggerId = useId()
  const longPress = useLongPress(() => menu?.handle.open(menuTriggerId))
  const when = formatRelativeTime(session.lastInteractedAt)
  /*
   * 打不开的行分两种,说的不是同一件事:
   *   · 有 `unsupportedReason` —— 这一行**自己**有问题(harness 不认识之类),就说那句;
   *   · 没有 —— 整台机器离线,页顶横幅已经说过一次,行只说它自己的(agent / 时间)。点不动由灰掉的样式表达,
   *     ❌ 不必 11 行重复同一句话。机器离线时状态由图标说(presentation 为 null ⇒ 灰点,❌ 替连不上的机器说「在跑」)。
   */
  /*
   * owner 10-09:一行里塞「状态 · harness · 时间」,手机宽度放不下,处处省略号。
   *   · 状态不写成字:左边头像的角标已经是它(SessionAvatar,同一份 presentation);
   *   · 任务名就是 agent 名(一个任务一个名字),标题行说过,❌ 再说一遍。
   * 打不开 / 没起来的行照旧写它自己的那句话(下面 rowMeta)。
   */
  const agentKind = phoneHost ? tFlow('phoneAgent') : session.harness
  const ownMeta = [agentKind, when].filter((x): x is string => !!x)
  /*
   * 没有记录可读的会话,新宿主照样打得开(spec session-always-openable,#6264):转录里是第一句话,
   * 为什么没起来说在那台机器那边。老宿主(不带 recordState)打不开,说一句「这里打不开」——
   * ❌ 把 `unsupportedReason` 那句开发者原文摊在行上。
   */
  const openable = rowOpens(session)
  const rowMeta: string[] = session.supported
    ? ownMeta
    : session.recordState === 'not-started'
      ? [t('agentWatch.sessions.notStarted'), agentKind, when].filter((x): x is string => !!x)
      : session.recordState === 'harness-unsupported'
        ? [t('agentWatch.sessions.harnessUnsupported'), agentKind].filter((x): x is string => !!x)
        : session.unsupportedReason
          ? [t('agentWatch.sessions.cannotOpen')]
          : ownMeta
  const meta = [...(tags ?? []), ...rowMeta].filter((x): x is string => !!x)

  return (
    <div
      className="gg-aw-item-wrap"
      data-depth={depth}
      style={depth > 0 ? { paddingInlineStart: `calc(${depth} * var(--spacing-lg))` } : undefined}
    >
    <Button
      variant="ghost"
      size="option"
      className="gg-list-row gg-row gg-aw-item"
      data-mobile=""
      data-emphasis={presentation?.emphasis || undefined}
      aria-disabled={openable ? undefined : true}
      disabled={!openable}
      data-session-id={session.conversationId}
      data-supported={session.supported ? 'true' : 'false'}
      {...(menu ? longPress : {})}
      onContextMenu={menu ? (event) => { event.preventDefault(); menu.handle.open(menuTriggerId) } : undefined}
      onClick={openable ? () => onOpen(session) : undefined}
    >
      <ListRowContent title={shownName} leading={
        <SessionAvatar
          agentId={session.agent?.userId}
          sessionId={session.conversationId}
          presentation={presentation}
          size={depth > 0 ? 28 : rootAvatarSize}
        />
      } subtitle={
        <span className="gg-aw-item-meta">
          {session.schedule ? <ScheduleMetaPart schedule={session.schedule} /> : null}
          {meta.map((part, i) => (
            <span key={part + String(i)} className="gg-aw-item-part">{part}</span>
          ))}
        </span>
      } />
    </Button>
    {childCount > 0 ? (
      <IconButton
        size="lg"
        className="gg-aw-item-menu"
        aria-expanded={childrenOpen}
        aria-label={t(childrenOpen ? 'agentWatch.sessions.collapseChildren' : 'agentWatch.sessions.expandChildren', { count: childCount })}
        data-testid="agent-watch-session-children-toggle"
        onClick={onToggleChildren}
      >
        {childrenOpen ? <ChevronUp /> : <ChevronDown />}
      </IconButton>
    ) : null}
    {menu ? <SessionMenuButton menu={menu.handle} target={menu.target} id={menuTriggerId} size="lg" className="gg-aw-item-menu" testId="agent-watch-session-menu" /> : null}
    </div>
  )
})
