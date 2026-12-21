import { useEffect, useRef, useState, type RefObject } from 'react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import type { GroupChatSettings, GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import { useChatStore } from '../../store/chatContext'
import { LayoutGrid, PhoneChatSquarePen, SquarePen, Users } from '@/lib/icons'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { Popover } from '../ui/Popover'
import { MenuItem, MenuSeparator } from '../ui/Menu'
import { ChatHeaderMenu } from './ChatHeaderMenu'
import { AppsButton, ChatAppsPicker } from './ChatAppsPicker'
import { openApp } from '../appSlot/useOpenApp'
import { useChatWorkspaceHeaderDensity } from '@renderer/features/tabs/use-chat-workspace-header-density'
import { useStripNarrow } from '../../session/renderer/features/tabs/tab-strip-narrow'
import { Unknown } from '../ui/Unknown'

interface ChatHeaderActionsProps {
  chatId?: string
  hideApps?: boolean
  isGroupChat: boolean
  isRoomChat: boolean
  infoShown: boolean
  showHeaderMenu: boolean
  mobile?: boolean
  membersInMenu?: boolean
  room?: {
    /** null until the roster is read: the count is a placeholder, ❌ 0. */
    snapshot: GroupCollabSnapshot | null
    settings: GroupChatSettings | null
    onReload: () => Promise<void>
  }
  moreButtonRef: RefObject<HTMLButtonElement | null>
  onSearch: () => void
  onCreateAgent?: () => void
  /** Creating an Agent is an item of the ⋯ menu, not a button of its own (a topic's drawer, whose head has ✕). */
  createInMenu?: boolean
  onOpenFolder: () => void
  onOpenInfo: (page?: 'main' | 'members') => void
  onCloseInfo: () => void
  onToggleHeaderMenu: () => void
  onCloseHeaderMenu: () => void
}

export const ChatHeaderActions = observer(function ChatHeaderActions({
  chatId, hideApps, isGroupChat, isRoomChat, infoShown, showHeaderMenu, mobile, membersInMenu, room, moreButtonRef,
  onSearch, onCreateAgent, createInMenu, onOpenFolder, onOpenInfo, onCloseInfo, onToggleHeaderMenu, onCloseHeaderMenu,
}: ChatHeaderActionsProps) {
  const { t } = useTranslation('messaging')
  const { activeChatId: currentChatId } = useChatStore('activeChatId')
  const activeChatId = chatId ?? currentChatId
  const narrow = useHeaderNarrow(moreButtonRef, Boolean(mobile))
  const density = useChatWorkspaceHeaderDensity(moreButtonRef)
  const appsButton = useRef<HTMLButtonElement>(null)
  const [popup, setPopup] = useState<{ chatId: string | null; kind: 'apps' | null }>({ chatId: activeChatId, kind: null })
  if (popup.chatId !== activeChatId) setPopup({ chatId: activeChatId, kind: null })
  const openPopup = (kind: 'apps') => { onCloseHeaderMenu(); setPopup({ chatId: activeChatId, kind }) }
  const closePopup = () => setPopup({ chatId: activeChatId, kind: null })
  const memberCount = room?.snapshot ? room.snapshot.humans.length + room.snapshot.agents.length : null
  const hasMembers = isRoomChat
  const toggleMembers = () => infoShown ? onCloseInfo() : onOpenInfo('members')
  const folded = density === 'menu'
  const labeled = density === 'labeled' || (density === undefined && !narrow)
  const showApps = !hideApps && !!activeChatId && !folded && (density !== undefined || !narrow)
  const membersInMore = hasMembers && (folded || membersInMenu)
  const appsInMore = !hideApps && folded && !!activeChatId
  const hasFoldedItems = folded && (membersInMore || appsInMore)
  const actionSize = density ? 'sm' : 'md'
  return <Popover.Root open={popup.kind === 'apps' && !mobile} modal={false} onOpenChange={(open) => open ? openPopup('apps') : closePopup()}>
    {onCreateAgent && !createInMenu ? (
      <IconButton className={mobile ? 'gg-room-create' : undefined} aria-label={t('chatList.createAgent')} title={t('chatList.createAgent')} onClick={onCreateAgent}>
        {mobile ? <PhoneChatSquarePen /> : <SquarePen />}
      </IconButton>
    ) : null}
    {hasMembers && !membersInMore ? <>
      <Button variant="ghost" size={actionSize} className={mobile ? 'min-h-[var(--control-h-touch)]' : undefined} data-pane-opener="" data-testid={AUTOMATION_TEST_IDS.chatHeaderMembersButton} aria-label={t('header.memberList')} title={t('header.memberList')} aria-pressed={infoShown}
        onClick={toggleMembers}>
        <Users className="text-[var(--faint-fg)]" />{memberCount ?? <Unknown className="w-[1.5ch]" />}
      </Button>
      {labeled && <span aria-hidden className="mx-1 h-4 border-s border-[var(--border)]" />}
    </> : null}
    {showApps && <>
      <Popover.Trigger ref={appsButton} onClick={onCloseHeaderMenu} render={<AppsButton size={actionSize} labeled={labeled} />} />
      {labeled && <span aria-hidden className="mx-1 h-4 border-s border-[var(--border)]" />}
    </>}
    <ChatHeaderMenu
      chatId={activeChatId} isGroupChat={isGroupChat} isRoomChat={isRoomChat} mobile={mobile} compactButton={density !== undefined} buttonRef={moreButtonRef}
      open={showHeaderMenu} onOpenChange={(open) => open ? onToggleHeaderMenu() : onCloseHeaderMenu()}
      onSearch={onSearch} onOpenFolder={onOpenFolder} onOpenInfo={() => isGroupChat ? onOpenInfo('main') : onOpenInfo()}
      onCreateAgent={createInMenu ? onCreateAgent : undefined}
      onOpenApps={!hideApps && activeChatId && density === undefined && narrow ? () => openPopup('apps') : undefined}
    >
      {membersInMore ? <MenuItem data-pane-opener="" icon={<Users size={16} />} onClick={toggleMembers}>
        {t('header.memberList')}{memberCount == null ? '' : ` (${memberCount})`}
      </MenuItem> : null}
      {appsInMore && <MenuItem icon={<LayoutGrid size={16} />} onClick={() => openPopup('apps')}>{t('header.apps')}</MenuItem>}
      {hasFoldedItems && !mobile && <MenuSeparator />}
    </ChatHeaderMenu>
    {!hideApps && activeChatId && popup.kind === 'apps' && <ChatAppsPicker chatId={activeChatId} onOpen={(app) => openApp(app.extensionId, activeChatId)} mobile={mobile} anchor={showApps ? appsButton : moreButtonRef} onClose={closePopup} />}
  </Popover.Root>
})

/** Tab strips already measure their block. Ordinary page headers measure only their own width. */
function useHeaderNarrow(ref: RefObject<HTMLElement | null>, mobile: boolean) {
  const stripNarrow = useStripNarrow(ref)
  const [pageNarrow, setPageNarrow] = useState(false)
  useEffect(() => {
    if (mobile || ref.current?.closest('.session-tab-bar')) return // a phone's is narrow: nothing to measure
    const header = ref.current?.closest<HTMLElement>('[data-chat-area-header]')
    if (!header) return
    const measure = () => setPageNarrow(header.getBoundingClientRect().width <= 560)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [ref, mobile])
  return mobile || stripNarrow || pageNarrow
}
