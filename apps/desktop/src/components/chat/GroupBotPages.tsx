import { useCallback, useId, useState, type CSSProperties } from 'react'
import { atCapacity, useGroupLimits } from '@/lib/usage/useLimitItems'
import { useTranslation } from 'react-i18next'
import type { ListenMode } from '@gugu/core/shared/types/chat'
import { Bot, Plus } from '@/lib/icons'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { useToast } from '../toastContext'
import { DropdownMenu, MenuItem } from '../ui/Menu'
import { BOT_PRODUCTS, type BotProduct } from '../bots/botProducts'
import { BotConnect, BotCreateDialog, BotSettings, type Head } from './BotPages'
import { IntegrationSection, IntegrationTitle } from './IntegrationDetails'
import { settingsErrorStyle, settingsRowSubtitleStyle, settingsRowTitleStyle } from './groupSettingsStyles'
import { groupBotPollLine, isOwnBot, type GroupBot } from '../../lib/groups/groupBots'
import { groupBotList, type GroupBotsState } from './useGroupBots'

// 群详情 → 机器人:列表(还没有 / 有几个),接入页和设置页(BotPages)在本群里的那一面。

type Viewer = { id: string | null; canManage: boolean }

const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, margin: '0 -8px', padding: '10px 8px', borderRadius: 'var(--radius-control)' }
const rowTextStyle: CSSProperties = { flex: 1, minWidth: 0 }
const rowLineStyle: CSSProperties = { color: 'var(--muted-fg)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
const emptyStyle: CSSProperties = { textAlign: 'center', padding: '40px 8px 24px', color: 'var(--muted-fg)', display: 'flex', flexDirection: 'column', alignItems: 'center' }
const emptyIconStyle: CSSProperties = { width: 44, height: 44, borderRadius: 'var(--radius-circle)', display: 'grid', placeItems: 'center', background: 'var(--muted)', color: 'var(--fg)' }
const emptyTitleStyle: CSSProperties = { ...settingsRowTitleStyle, margin: '12px 0 6px' }

export function GroupBotList({ chatId, bots, viewer, nameOf, head, bodyStyle, onOpen, onConnect }: {
  chatId: string
  bots: GroupBotsState
  viewer: Viewer
  /** A member's display name (the creator of someone else's bot). */
  nameOf: (userId: string) => string | null
  head: Head
  bodyStyle: CSSProperties
  onOpen: (botId: string) => void
  onConnect: (botId: string) => void
}) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  // The 新建机器人 dialog being filled in: for a product of the market's list, or for any other bot.
  const [adding, setAdding] = useState<{ product?: BotProduct } | null>(null)
  const limits = useGroupLimits(chatId, false)
  const full = [limits.bots, limits.members].find(atCapacity)
  const list = bots.bots
  const now = Date.now()
  // In the group, or waiting for its managers' approval (「待审批」, as any agent added there); one removed is not listed.
  const seated = list?.filter((bot) => bot.seated || bot.pending) ?? null
  // What the bot is gets picked here, as in the market: its connection instructions are written for it.
  const add = (variant: 'primary' | 'secondary') => (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger render={<Button variant={variant} className={variant === 'secondary' ? 'w-full' : undefined} disabled={!!full} data-testid="group-bot-add">
        <Plus size={14} />{t('group.bots.add')}
      </Button>} />
      {/* The dialog it opens takes focus. */}
      <DropdownMenu.Content side="bottom" align="center" sideOffset={4} finalFocus={false}>
        {BOT_PRODUCTS.map((product) => (
          <MenuItem key={product.id} icon={product.icon(16)} data-testid={`group-bot-add-${product.id}`} onClick={() => setAdding({ product })}>{product.name}</MenuItem>
        ))}
        <MenuItem icon={<Bot size={16} />} data-testid="group-bot-add-other" onClick={() => setAdding({})}>{t('group.bots.otherProduct')}</MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
  const created = (botId: string) => {
    // A group whose managers approve agents queues it, as any agent added there: the same notice says so.
    if (groupBotList.peekValue(chatId)?.find((entry) => entry.id === botId)?.pending) toast(t('group.picker.agentRequestPending'), 'success')
    setAdding(null)
    onConnect(botId)
  }
  const line = (bot: GroupBot) => {
    const own = isOwnBot(bot, viewer.id)
    const owner = !own && bot.ownerUserId ? nameOf(bot.ownerUserId) : null
    return [owner ? t('group.bots.ownedBy', { name: owner }) : null, bot.origin, groupBotPollLine(t, bot, now)].filter(Boolean).join(' · ')
  }
  return (
    <>
      {head(t('group.bots.title'))}
      <div style={bodyStyle} data-testid="group-bot-list">
        {seated === null ? null : seated.length === 0 ? (
          <div style={emptyStyle}>
            <span style={emptyIconStyle}><Bot size={22} /></span>
            <div style={emptyTitleStyle}>{t('group.bots.emptyTitle')}</div>
            <div>{t('group.bots.emptyBody')}</div>
            <div className="mt-4">{add('primary')}</div>
          </div>
        ) : (
          <>
            {seated.map((bot) => {
              const own = isOwnBot(bot, viewer.id)
              const open = () => onOpen(bot.id)
              return (
                <div key={bot.id} className={own ? 'gg-row cursor-pointer' : undefined} role={own ? 'button' : undefined} tabIndex={own ? 0 : undefined}
                  data-testid="group-bot-row" style={rowStyle} onClick={own ? open : undefined}
                  onKeyDown={own ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open() } } : undefined}>
                  <Avatar name={bot.name} avatarUrl={bot.avatar} seed={bot.id} size={36} isAgent />
                  <div style={rowTextStyle}>
                    <div className="flex items-center gap-[6px] font-medium">{bot.name}
                      {bot.pending ? <Chip appearance="filled" data-testid="group-bot-pending">{t('groupInvite.pendingApproval', { ns: 'contacts' })}</Chip> : null}</div>
                    <div style={rowLineStyle}>{line(bot)}</div>
                  </div>
                </div>
              )
            })}
            <div className="mt-3">{add('secondary')}</div>
          </>
        )}
        {full && !bots.error && <div role="status" style={settingsRowSubtitleStyle}>{full.message}</div>}
        {bots.error ? <div role="alert" style={settingsErrorStyle}>{bots.error}</div> : null}
      </div>
      {adding ? <BotCreateDialog create={bots.create} error={bots.error} initial={adding.product} onClose={() => setAdding(null)} onCreated={created} /> : null}
    </>
  )
}

export function GroupBotConnect({ chatId, bots, botId, head, bodyStyle }: {
  chatId: string
  bots: GroupBotsState
  botId: string
  head: Head
  bodyStyle: CSSProperties
}) {
  const reread = useCallback(() => groupBotList.refresh(chatId), [chatId])
  return <BotConnect bot={bots.bots?.find((entry) => entry.id === botId) ?? null} botId={botId} error={bots.error}
    reread={reread} head={head} bodyStyle={bodyStyle} />
}

/** 收到什么 is the group managers' to change; the creator sees it like everyone else. */
export function GroupBotSettings({ groupName, bots, botId, viewer, head, bodyStyle, onConnect, onDeleted }: {
  groupName: string | null
  bots: GroupBotsState
  botId: string
  viewer: Viewer
  head: Head
  bodyStyle: CSSProperties
  onConnect: (botId: string) => void
  onDeleted: () => void
}) {
  const { t } = useTranslation('messaging')
  const listenId = useId()
  const bot = bots.bots?.find((entry) => entry.id === botId) ?? null
  if (!bot) return <>{head(t('group.bots.title'))}<div style={bodyStyle}>{bots.error ? <div role="alert" style={settingsErrorStyle}>{bots.error}</div> : null}</div></>
  const listen: ListenMode = bot.listenMode ?? 'passive'
  const listenLabel = (mode: ListenMode) => t(mode === 'passive' ? 'group.bots.listenPassive' : 'group.bots.listenActive')
  return (
    <BotSettings bot={bot} actions={bots} error={bots.error} own={isOwnBot(bot, viewer.id)} head={head} bodyStyle={bodyStyle}
      title={<IntegrationTitle parent={t('group.bots.title')} title={t('group.bots.detailTitle')} />}
      subtitle={groupName && t('group.bots.inNamedGroup', { name: groupName })} onConnect={onConnect} onDeleted={onDeleted}
      groups={
        <IntegrationSection title={groupName ? t('group.bots.groupMessages', { name: groupName }) : t('group.bots.receives')}>
          {viewer.canManage ? (
            <div role="radiogroup" aria-label={t('group.bots.receives')} data-testid="group-bot-receives" className="divide-y divide-[var(--border)]">
              {(['passive', 'active'] as const).map((mode) => (
                <label key={mode} className="flex min-h-11 cursor-pointer items-center gap-3 py-2">
                  <input type="radio" name={listenId} value={mode} checked={listen === mode} className="size-4 shrink-0 accent-[var(--fg)] dark:[color-scheme:dark]"
                    onChange={() => { void bots.setListenMode(bot, mode) }} />
                  {listenLabel(mode)}
                </label>
              ))}
            </div>
          ) : <div data-testid="group-bot-receives" className="py-3">{listenLabel(listen)}</div>}
        </IntegrationSection>
      } />
  )
}
