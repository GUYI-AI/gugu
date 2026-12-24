import type { ServerSshInstallInfo } from '../../../../shared/server-ssh-install'
import { useEffect, useRef, useState } from 'react'
import { refreshFailure, replica, useReplica } from '../../../lib/replica'
import { useTranslation } from 'react-i18next'

import { canOpenNewSessionOnDevice, openNewSessionOnDevice } from '../../../lib/sessionpageNewSessionBridge'
import { useDevicesStore } from '../../../store/devicesContext'
import { cn } from '../../../lib/cn'
import { Button } from '../../ui/Button'
import { ApproveLinkField } from './ApproveLinkField'
import { CommandBlock } from './CommandBlock'
import { MissingDownloadSite } from './SelfHostingGuide'
import { MachineLimitNotice } from './MachineLimitNotice'
import { recentMachineLimitRefusals } from './machineLimitReplicas'
import { newlyAppearedDevices } from './addServerFormat'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { desktopIpc } from '../../../platform/desktopIpc'
import { InlineAction } from './InlineAction'
import { ReadFailedLine } from '@/components/ui/ReadFailedLine'
import { messageForUser } from '@/lib/userFacingError'

// #6264 远程隧道(SSH 连不上的机器):「添加一台机器」菜单里的第二种装法,选了它就在那块里展开这一段。
// 照 Tailscale「Add device → Linux server」:那一行 + 复制 → 执行后终端打出链接和短码 → 网页上允许 → 几秒后上线;
// 就地等着新机器出现(订阅的就是设备列表本身),上线了当场翻成「✓ 已添加」,❌ 让人自己回列表里找。
// 那一行本身不带凭据、不会过期;有时效的是它打出来的短码(15 分钟)—— 过期了在那台机器上重新执行这一行就会给一个新的,
// 所以「重新生成」说成这句话,❌ 另摆一颗重新取同一行命令的假按钮。

const text = 'text-[length:var(--font-body)] leading-[1.5]'
const caption = 'text-[length:var(--font-caption)] leading-[1.5]'
const muted = 'text-[var(--muted-fg)]'

/** What the one-line install command needs from this desktop (its address, the package to fetch). */
const sshInstallInfo = replica({
  name: 'sshInstallInfo',
  scope: 'device',
  read: async () => await desktopIpc()!.rpc['server-ssh-install:info'](),
  // A different build can open the same profile with a different backend or download site.
  keep: 0,
})

/** 起点往前放一点:库的钟与这台电脑的钟差个几十秒也不漏。 */
const MACHINE_LIMIT_CHECK_SLACK_MS = 60_000

type OneLineInstallProps = {
  /** 新机器上线后点「完成」(或「在这台机器上新建任务」)。还在等时的「取消」在外面那块的头上。 */
  onAdded: (deviceId: string) => void
  /** #6264 机器数到上限时句尾的「升级会员」。 */
  onUpgrade?: () => void
  /** #6264 机器数到上限时句尾的「移除一台机器」(收起这块,回到设备列表)。 */
  onRemoveMachine?: () => void
}

export function OneLineInstall(props: OneLineInstallProps) {
  const { t } = useTranslation('settings')
  const infoReading = useReplica(sshInstallInfo, desktopIpc() ? [] : null)
  if (infoReading.state === 'unknown') return <LoadingIndicator size="inline" />
  if (infoReading.state === 'error') {
    return <ReadFailedLine phone={<div className={text} role="alert">
      {messageForUser(infoReading.error)}{' '}
      {infoReading.retry && <InlineAction onClick={infoReading.retry}>{t('devices.retry')}</InlineAction>}
    </div>} message={messageForUser(infoReading.error)} onRetry={infoReading.retry} />
  }
  if (!infoReading.value) {
    return <div className={text} data-testid="add-server-one-line">
      <MissingDownloadSite />
    </div>
  }
  return <InstallCommand {...props} info={infoReading.value} />
}

function InstallCommand({ info, onAdded, onUpgrade, onRemoveMachine }: OneLineInstallProps & { info: NonNullable<ServerSshInstallInfo> }) {
  const { t } = useTranslation('settings')
  const { devices } = useDevicesStore()
  const since = useRef<string | null>(null)
  if (since.current === null) since.current = new Date(Date.now() - MACHINE_LIMIT_CHECK_SLACK_MS).toISOString()
  const [useWget, setUseWget] = useState(false)
  // 这一段出现时已有的机器:之后新出现、且在线的那台就是照这一行装上的。
  const known = useRef<Set<string> | null>(null)
  if (known.current === null) known.current = new Set(devices.map((d) => d.device_id))
  const appeared = newlyAppearedDevices(known.current, devices).at(0)
  // #6264 那台机器在确认页点「允许」时、或领取登录结果时,库因为机器上限拒了它:这里就地停下说清楚,❌ 一直转圈等。
  const check = useReplica(recentMachineLimitRefusals, appeared ? null : [since.current])
  const refusal = check.state === 'value' ? check.value : null
  // 问不到不打断添加流程:接着等、下一拍再问,只在等待那行下面说一句。
  const checkFailed = refreshFailure(check) !== null

  const command = useWget ? info.installCommandWget : info.installCommand

  // 命令一到就把焦点放到「复制」上 —— 这一块的第一件事就是复制它。只在焦点还停在这块本身(展开时放在那儿的)
  // 或掉到了 body 上时才挪,❌ 抢走人已经放到别处的焦点;只挪第一次,切 wget 不再挪。
  const rootRef = useRef<HTMLDivElement>(null)
  const copyRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const root = rootRef.current
    const button = copyRef.current
    if (!root || !button) return
    const doc = root.ownerDocument
    const active = doc.activeElement
    const panel = root.closest('[data-testid="settings-add-server-panel"]')
    if (!active || active === doc.body || active === panel) button.focus()
  }, [])

  return (
    <div ref={rootRef} className="flex flex-col gap-3" data-testid="add-server-one-line">
      <div className={cn(text, 'text-[var(--fg)]')}>{t('devices.addServer.oneLine.runThis')}</div>
      <CommandBlock command={command} testId="add-server-install-command" copyButtonRef={copyRef} />
      {!info.selfHosted && <div className={cn(caption, muted)}>{t('devices.addServer.oneLine.next')}</div>}
      {info.selfHosted && !appeared && (
        <>
          <div className={cn(caption, muted)}>{t('devices.addServer.oneLine.nextPaste')}</div>
          <ApproveLinkField />
        </>
      )}
      <Button size="sm" variant="ghost" className={cn('-ml-2 self-start', caption)} onClick={() => setUseWget((v) => !v)}>
        {useWget ? t('devices.addServer.oneLine.curlToggle') : t('devices.addServer.oneLine.wgetToggle')}
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className={cn(text, 'flex items-center gap-2')} aria-live="polite" data-testid="add-server-one-line-status">
          {appeared ? (
            // 「已添加」这句话自己说清了,❌ 再配一枚绿勾(装饰图标 + 装饰色)。
            <span className="text-[var(--fg)]">{t('devices.addServer.oneLine.appeared', { name: appeared.label })}</span>
          ) : refusal ? (
            <div className="text-[var(--fg)]" role="alert">
              <MachineLimitNotice refusal={refusal} onUpgrade={onUpgrade} onRemoveMachine={onRemoveMachine} onAvailable={() => { void recentMachineLimitRefusals.reset(since.current!) }} />
            </div>
          ) : (
            <>
              {/* 在等那台机器连上来 = live(connecting)。 */}
              <LoadingIndicator size="inline" className="text-live" />
              <span className={muted}>{t('devices.addServer.oneLine.waiting')}</span>
              {checkFailed && <span className={cn(caption, muted)} data-testid="add-server-limit-check-failed">{t('devices.addServer.oneLine.limitCheckFailed')}</span>}
            </>
          )}
        </div>
        <div className="ml-auto flex gap-2">
          {appeared && (
            <>
              {canOpenNewSessionOnDevice() && (
                <Button size="sm" onClick={() => { onAdded(appeared.device_id); openNewSessionOnDevice(appeared.device_id) }}>
                  {t('devices.addServer.newTask')}
                </Button>
              )}
              <Button size="sm" variant="primary" onClick={() => onAdded(appeared.device_id)}>{t('devices.addServer.close')}</Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
