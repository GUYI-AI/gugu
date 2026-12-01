import { useTranslation } from 'react-i18next'
import { UserRound, Users, X, Zap } from '@/lib/icons'
import { MenuItem } from '../../ui/Menu'
import { IconButton } from '../../ui/IconButton'
import { AddFriendSearch } from '../../AddFriendSearch'
import { AUTOMATION_TEST_IDS } from '../../../lib/automationDom'
import { platform } from '../../../platform'

const PLUS_MENU_ITEM_STYLE_DESKTOP: React.CSSProperties = { minHeight: 'var(--control-h-lg)', fontSize: 'var(--font-body)' }
const PLUS_MENU_ITEM_STYLE_TOUCH: React.CSSProperties = { minHeight: 'var(--control-h-touch)', fontSize: 'var(--font-title)' }
const ADD_FRIEND_BODY_STYLE: React.CSSProperties = { position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, overflow: 'hidden' }
const ADD_FRIEND_HEADER_STYLE: React.CSSProperties = { display: 'flex', alignItems: 'center', padding: '14px 16px 10px', borderBottom: '1px solid var(--border-color)' }
const ADD_FRIEND_TITLE_STYLE: React.CSSProperties = { flex: 1, fontSize: 'var(--font-title)', lineHeight: 'var(--lh-title)', fontWeight: 600, color: 'var(--text-primary)' } // #7333 弹层标题 16/24

// ── AddFriendModal ─────────────────────────────────────────────────────────────

// @@@add-friend-unify 弹窗只是一层壳：搜索加人的实现复用 AddFriendSearch，与通讯录「添加联系人」
// 路由同一条链路（同一搜索框 / 结果行 / 附言发送流）。此前这里自写了一套搜索 UI + 结果行，与
// NewFriendsPanel 的搜索态重复；unify 后统一走 AddFriendSearch，并因此获得附言 dialog（原弹窗是即发）。
export function AddFriendContent({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('messaging')
  return (
      <div style={ADD_FRIEND_BODY_STYLE}>
        {/* Header */}
        <div style={ADD_FRIEND_HEADER_STYLE}>
          <span style={ADD_FRIEND_TITLE_STYLE}>{t('chatList.addContact')}</span>
          <IconButton aria-label={t('common.close')} size="sm" onClick={onClose}>
            <X />
          </IconButton>
        </div>

        <AddFriendSearch autoFocus onBack={onClose} />
      </div>
  )
}

// ── PlusMenu ───────────────────────────────────────────────────────────────────
// The shared social actions are always present. A task-host capability may contribute New task;
// targets without the task renderer omit the action instead of advertising a dead destination.

interface PlusMenuItemsProps {
  onSessionCreate?: () => void
  onGroupChat: () => void
  onAddFriend: () => void
  onScan?: () => void
  /** Phone More contains social/project actions; the separate pen owns Agent creation. */
  mobile?: boolean
}

export function PlusMenuItems({ onSessionCreate, onGroupChat, onAddFriend, onScan, mobile = false }: PlusMenuItemsProps) {
  const { t } = useTranslation('messaging')
  const phoneItems = mobile ? [
    { testid: 'plus-menu-create-group', icon: <Users size={15} />, label: t('chatList.createGroupMobile'), onClick: onGroupChat },
    { testid: 'plus-menu-add-friend', icon: <UserRound size={15} />, label: t('chatList.addContact'), onClick: onAddFriend },
  ] : null
  // design line 592: 新建群聊 (contacts icon) + 添加联系人 (add-person icon)
  const items = [
    ...(phoneItems ?? [
    ...(onSessionCreate
      ? [{
          testid: AUTOMATION_TEST_IDS.mobileSessionCreateAction,
          icon: <Zap size={15} />,
          label: t('chatList.createTask'),
          onClick: onSessionCreate,
        }]
      : []),
    {
      testid: 'plus-menu-create-group',
      // design: contacts SVG from line 592 (#pm-newgroup)
      icon: (
        <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24">
          <g fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="9" cy="6" r="4"/>
            <path strokeLinecap="round" d="M15 9a3 3 0 1 0 0-6"/>
            <ellipse cx="9" cy="17" rx="7" ry="4"/>
            <path strokeLinecap="round" d="M18 14c1.754.385 3 1.359 3 2.5c0 1.03-1.014 1.923-2.5 2.37"/>
          </g>
        </svg>
      ),
      label: t('chatList.createGroup'),
      onClick: onGroupChat,
    },
    {
      testid: 'plus-menu-add-friend',
      // design: add-person SVG from line 592 (#pm-addcontact)
      icon: (
        <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24">
          <g fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="6" r="4"/>
            <circle cx="17" cy="18" r="4"/>
            <path strokeLinecap="round" strokeLinejoin="round" d="M17 16.667v2.666M15.667 18h2.666"/>
            <path d="M14 20.834c-.634.108-1.305.166-2 .166c-3.866 0-7-1.79-7-4s3.134-4 7-4c1.713 0 3.283.352 4.5.936"/>
          </g>
        </svg>
      ),
      label: t('chatList.addContact'),
      onClick: onAddFriend,
    },
    ]),
    // @@@scan-frame-icon (#537) — gated on barcodeScan capability; not in design dropdown but kept for native-scan devices
    ...(onScan && platform.capabilities.barcodeScan
      ? [{
          testid: 'plus-menu-scan',
          icon: (
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path d="M2.5 6V4A1.5 1.5 0 0 1 4 2.5H6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M13.5 10v2A1.5 1.5 0 0 1 12 13.5H10" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ),
          label: t('chatList.scan'),
          onClick: onScan,
        }]
      : []),
  ]

  return (
    <>
      {items.map((item) => (
        <MenuItem
          key={item.label}
          data-testid={item.testid}
          onClick={item.onClick}
          icon={item.icon}
          style={mobile ? PLUS_MENU_ITEM_STYLE_TOUCH : PLUS_MENU_ITEM_STYLE_DESKTOP}
        >
          {item.label}
        </MenuItem>
      ))}
    </>
  )
}
