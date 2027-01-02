import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus } from '@/lib/icons'
import { MarketDetailDialog, useMarketDetailConfirmation } from '@renderer/features/apps/panel/market-detail-dialog'
import { useChatStoreSelect } from '../../store/chatContext'
import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { useAgentRemovalPrompt } from '../agentsettings/useAgentRemovalPrompt'
import { BotConnect, BotSettings } from '../chat/BotPages'
import { WebhookDialog } from '../chat/GroupWebhookPages'
import { IntegrationLink, IntegrationRow, IntegrationSection } from '../chat/IntegrationDetails'
import { myBotList, useMyBots, type MyBotsState } from '../chat/useGroupBots'
import { UI_EVENTS } from '../../lib/session/uiEvents'
import { InRequestWindow } from '../InRequestWindow'
import { settingsErrorStyle, settingsRowSubtitleStyle } from '../chat/groupSettingsStyles'
import type { MyBot } from '../../lib/groups/groupBots'

const bodyStyle: CSSProperties = { padding: '12px 24px 24px', overflowY: 'auto', minHeight: 0 }
const head = (title: ReactNode) => <div className="shrink-0 px-6 pt-5 pr-16 text-lg font-semibold">{title}</div>

/** Mounted once in MainLayout: a group member's card asks for the dialog from wherever it was opened. */
export function MyBotDialogHost() {
  const [botId, setBotId] = useState<string | null>(null)
  useEffect(() => {
    const open = (event: Event) => setBotId((event as CustomEvent<{ botId: string }>).detail.botId)
    window.addEventListener(UI_EVENTS.openMyBot, open)
    return () => window.removeEventListener(UI_EVENTS.openMyBot, open)
  }, [])
  return botId ? <InRequestWindow key={botId}><AskedBot botId={botId} onClose={() => setBotId(null)} /></InRequestWindow> : null
}

function AskedBot({ botId, onClose }: { botId: string; onClose: () => void }) {
  return <MyBotDialog bots={useMyBots()} botId={botId} onClose={onClose} />
}

/** One of the viewer's own bots, from the market, contacts or a member's card: its settings, and the connect page while there is a key to show. */
export function MyBotDialog({ bots, botId, connect = false, onClose }: {
  /** The page's own: what failed while creating is said here. */
  bots: MyBotsState
  botId: string
  /** Opens on the connect page (just created). */
  connect?: boolean
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  const [connecting, setConnecting] = useState(connect)
  const bot = bots.bots?.find((entry) => entry.id === botId) ?? null
  const reread = useCallback(() => myBotList.refresh(), [])
  // As wide as an agent's details, whose rows these are the like of.
  return (
    <MarketDetailDialog onClose={onClose} width="min(420px, 100%)">
      <div className="flex max-h-[calc(100dvh-32px)] min-h-0 flex-col">
        {connecting
          ? <BotConnect bot={bot} botId={botId} error={bots.error} reread={reread} head={head} bodyStyle={bodyStyle} />
          : bot ? <BotSettings bot={bot} actions={bots} error={bots.error} own head={head} bodyStyle={bodyStyle}
            title={t('group.bots.detailTitle')} subtitle={t('group.bots.groupCount', { count: bot.groups.length })}
            groups={<BotGroups bot={bot} bots={bots} />} onConnect={() => setConnecting(true)} onDeleted={onClose} />
            : <div style={bodyStyle}>{bots.error ? <div role="alert" style={settingsErrorStyle}>{bots.error}</div> : null}</div>}
      </div>
    </MarketDetailDialog>
  )
}

/** 所在的群: what it receives in each (its managers change that on the group's own page), leaving one, and adding it to more. */
function BotGroups({ bot, bots }: { bot: MyBot; bots: MyBotsState }) {
  const { t } = useTranslation('messaging')
  const chats = useChatStoreSelect((store) => store.chats)
  const [adding, setAdding] = useState(false)
  const removalPrompt = useAgentRemovalPrompt()
  // This dialog's own question: the app-wide one opens underneath it.
  const ask = useMarketDetailConfirmation()
  const nameOf = (chatId: string) => chats.find((chat) => chat.id === chatId)?.name ?? null
  const held = new Set(bot.groups.map((group) => group.chatId))
  const offered = chats.filter((chat) => chat.kind === 'group' && chat.name && !held.has(chat.id))
  const leave = async (chatId: string) => {
    const prompt = removalPrompt(bot, [{ id: chatId, name: nameOf(chatId) ?? '—' }])
    if (await ask({ ...prompt, variant: 'destructive' })) await bots.removeFromGroup(bot, chatId)
  }
  return (
    <IntegrationSection title={t('group.bots.inGroup')}>
      {bot.groups.map((group) => (
        <IntegrationRow key={group.chatId} label={nameOf(group.chatId) ?? '—'}>
          {group.pending ? <Chip appearance="filled">{t('groupInvite.pendingApproval', { ns: 'contacts' })}</Chip> : <>
            {t(group.listenMode === 'active' ? 'group.bots.listenActive' : 'group.bots.listenPassive')}
            <Button variant="secondary" size="sm" className="ms-2" data-testid="my-bot-leave-group"
              onClick={() => { void leave(group.chatId) }}>{t('group.bots.removeFromGroup')}</Button>
          </>}
        </IntegrationRow>
      ))}
      <IntegrationLink icon={<Plus size={17} />} label={t('group.bots.addToGroup')} testId="my-bot-add-group" onClick={() => setAdding(true)} />
      {adding ? (
        <WebhookDialog testId="my-bot-groups" onClose={() => setAdding(false)} title={t('group.bots.addToGroup')}
          body={<div className="max-h-80 overflow-y-auto">
            {offered.map((chat) => (
              <Button key={chat.id} variant="ghost" className="w-full !justify-start" data-testid="my-bot-group-choice"
                onClick={() => { setAdding(false); void bots.addToGroup(bot, chat.id) }}>
                <span className="truncate">{chat.name}</span>
              </Button>
            ))}
            {!offered.length && <div style={settingsRowSubtitleStyle}>{t('group.bots.noOtherGroups')}</div>}
          </div>}
          actions={<Button variant="secondary" onClick={() => setAdding(false)}>{t('common.cancel')}</Button>} />
      ) : null}
    </IntegrationSection>
  )
}
