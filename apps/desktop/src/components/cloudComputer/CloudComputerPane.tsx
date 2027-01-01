// 「云电脑」这一栏(市场里,电脑与手机同一份):首页、购买、我的那一台(交付中 / 可重开 / 管理)。
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/store/auth'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { Unknown } from '@/components/ui/Unknown'
import { cloudComputerUsage, useCloudComputerUsage, useMyCloudComputer, usePayingCloudComputer } from '@/lib/billing/myCloudComputer'
import { cloudComputer, useCloudComputer } from '@/lib/devices/cloudComputer'
import { refreshFailure, retryOf, valueOf } from '@/lib/replica'
import '@/i18n/registerCloudComputersCatalog'
import type { AgentOnComputer } from './agents'
import { BuyPage } from './BuyPage'
import { DeliveryPage } from './DeliveryPage'
import { ListPage } from './ListPage'
import { ManagePage } from './ManagePage'
import { SparePage } from './SparePage'
import type { CloudComputerData } from './data'
import { cloudComputerView } from './view'
import { cloudComputerErrorText } from './words'

type Props = {
  /** 在这台云电脑上新建一个智能体;带一句话 = 先填进输入框。 */
  onNewAgent?: (deviceId: string, prompt?: string) => void
  onOpenAgent?: (agent: AgentOnComputer) => void
}

/** 看着它交付完的那一次,留在交付页上说一声「是你的了」;之后再进来就是管理页。 */
function Mine({ data, onBack, onBuy, onNewAgent, onOpenAgent }: {
  data: CloudComputerData
  onBack: () => void
  onBuy: () => void
  onNewAgent?: (prompt?: string) => void
  onOpenAgent?: (agent: AgentOnComputer) => void
}) {
  const { view } = data
  const delivering = view.kind === 'paying' || view.kind === 'delivering'
  const [watched, setWatched] = useState(delivering)
  if (delivering && !watched) setWatched(true)
  const justReady = watched && view.kind === 'computer' && !view.trouble
  if (delivering || view.kind === 'refunding' || justReady) return <DeliveryPage data={data} onBack={onBack} onBuy={onBuy} onNewAgent={onNewAgent} />
  if (view.kind === 'spare') return <SparePage data={data} onBack={onBack} />
  return <ManagePage onRenew={onBuy} data={data} onBack={onBack} onNewAgent={onNewAgent} onOpenAgent={onOpenAgent} />
}

function LoadFailure({ reading }: { reading: ReturnType<typeof useMyCloudComputer> | ReturnType<typeof useCloudComputer> | null }) {
  const { t } = useTranslation('cloudComputers')
  const error = reading && refreshFailure(reading)
  return (
    <div className="p-4">
      <ReadFailed kind="page" message={t('loadFailed')} advice={error ? cloudComputerErrorText(t, error) : undefined}
        onRetry={(reading && retryOf(reading)) ?? (() => cloudComputer.refresh())} />
    </div>
  )
}

export function CloudComputerPane(props: Props) {
  const { user } = useAuth()
  return <AccountPane key={user?.id} {...props} />
}

function AccountPane({ onNewAgent, onOpenAgent }: Props) {
  const billingReading = useMyCloudComputer()
  const cloudReading = useCloudComputer()
  const paying = usePayingCloudComputer()
  const [renewOwn, setRenewOwn] = useState(false)
  const [page, setPage] = useState<'list' | 'buy' | 'mine'>('list')
  const billing = valueOf(billingReading)
  const cloud = valueOf(cloudReading)
  const snapshot = cloud?.available ? cloud.snapshot : null
  const usage = useCloudComputerUsage(!!billing?.mine && !!snapshot?.plan)
  // 管家那份平时只在变的时候重问;打开这一栏是要看此刻的。
  useEffect(() => { void cloudComputer.refresh() }, [])
  // 时长同理:刚交到手上那一刻读到的还是空的,进它那一页时再问一次。
  useEffect(() => { if (page === 'mine') void cloudComputerUsage.refresh() }, [page])

  const failed = refreshFailure(billingReading) ? billingReading : refreshFailure(cloudReading) ? cloudReading : null
  if (failed || cloud?.available === false) return <LoadFailure reading={failed} />
  if (!billing || !snapshot) return <div className="p-4"><Unknown className="h-24 w-full" /></div>

  const view = cloudComputerView(billing.mine, snapshot, paying)
  const data: CloudComputerData = { billing, snapshot, view, usage: valueOf(usage) ?? null }
  const list = () => setPage('list')
  const newAgent = onNewAgent && snapshot.deviceId ? (prompt?: string) => onNewAgent(snapshot.deviceId!, prompt) : undefined

  const buy = (own: boolean) => { setRenewOwn(own); setPage('buy') }
  if (page === 'buy') return <BuyPage billing={billing} renewOwn={renewOwn} onBack={list}
    onPurchased={() => setPage(billing.ownerKind === 'shared' ? 'list' : 'mine')} />
  if (page === 'mine' && view.kind !== 'none') {
    return <Mine data={data} onBack={list} onBuy={() => buy(true)} onNewAgent={newAgent} onOpenAgent={onOpenAgent} />
  }
  return <ListPage data={data} onBuy={() => buy(false)} onOpen={() => setPage('mine')} />
}
