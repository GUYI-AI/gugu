import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot } from '@/lib/icons'
import { MarketList, MarketRow } from '@renderer/features/apps/panel/desktop-market-list'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { queryScore } from '@shared/extensions/query-score'
import { Avatar } from '../Avatar'
import { BotCreateDialog } from '../chat/BotPages'
import { useMyBots } from '../chat/useGroupBots'
import { groupBotPollLine } from '../../lib/groups/groupBots'
import { BOT_PRODUCTS, type BotProduct } from './botProducts'
import { MyBotDialog } from './MyBotDialog'

const matches = (query: string, text: string) => !query.trim() || !!queryScore(query.trim(), text)

/** 市场 → 智能体: the bot products one can connect, and any other bot, each through 新建机器人. */
export function MarketBotProducts({ query }: { query: string }) {
  const { t } = useTranslation('messaging')
  const { translate } = useSessionMessages()
  const bots = useMyBots()
  const [creating, setCreating] = useState<{ product?: BotProduct } | null>(null)
  const [created, setCreated] = useState<string | null>(null)
  const shown = BOT_PRODUCTS.filter((product) => matches(query, [product.name, product.origin, product.publisher].join('\n')))
  // Any other program that speaks the Bot API: the list of products does not close the door on it.
  const other = matches(query, [t('group.bots.otherProduct'), t('group.bots.title')].join('\n'))
  if (!shown.length && !other) return null
  return (
    <>
      <MarketList heading title={t('group.bots.title')} testId="bot-market-grid">
        {shown.map((product) => (
          <MarketRow key={product.id} testId={`bot-market-card-${product.id}`} name={product.name} icon={product.icon(36)}
            description={translate('apps.marketPublisher', { name: product.publisher })} onOpen={() => setCreating({ product })} />
        ))}
        {other ? <MarketRow testId="bot-market-card-other" name={t('group.bots.otherProduct')} icon={<Bot size={36} />}
          description={t('group.bots.otherProductHint')} onOpen={() => setCreating({})} /> : null}
      </MarketList>
      {creating ? <BotCreateDialog create={bots.create} error={bots.error} initial={creating.product}
        onClose={() => { bots.clearError(); setCreating(null) }} onCreated={(botId) => { setCreating(null); setCreated(botId) }} /> : null}
      {created ? <MyBotDialog bots={bots} botId={created} connect onClose={() => setCreated(null)} /> : null}
    </>
  )
}

/** 已安装 → 智能体: the account's bots, whichever device is looked at. */
export function InstalledBots({ query }: { query: string }) {
  const { t } = useTranslation('messaging')
  const bots = useMyBots()
  const [open, setOpen] = useState<string | null>(null)
  const now = Date.now()
  const shown = (bots.bots ?? []).filter((bot) => matches(query, [bot.name, bot.origin ?? ''].join('\n')))
  return (
    <>
      {shown.length ? (
        <MarketList heading title={t('group.bots.title')} testId="installed-bots">
          {shown.map((bot) => (
            <MarketRow key={bot.id} testId={`installed-bot-${bot.id}`} name={bot.name}
              icon={<Avatar name={bot.name} avatarUrl={bot.avatar} seed={bot.id} size={36} isAgent />}
              description={[bot.origin, t('group.bots.groupCount', { count: bot.groups.length }), groupBotPollLine(t, bot, now)].filter(Boolean).join(' · ')}
              onOpen={() => setOpen(bot.id)} />
          ))}
        </MarketList>
      ) : null}
      {bots.error && !open ? <div className="mk-status" role="alert">{bots.error}</div> : null}
      {open ? <MyBotDialog bots={bots} botId={open} onClose={() => setOpen(null)} /> : null}
    </>
  )
}
