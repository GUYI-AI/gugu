import { deviceVersionLabel } from '../../lib/devices/deviceVersionLabel'
import { useTranslation } from 'react-i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { boundAgentsBlock, type BoundAgentsState, type DeviceRowModel } from '../../lib/deviceRowModel'
import { Button } from '../ui/Button'
import { AskSheet, AskText } from '../ui/Ask'
import { Checkbox } from '@renderer/lib/ui/checkbox'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { useTheme } from '@/store/theme'

// #6264「移除这台机器」的确认页。移除是「这个账号不再用这台机器」,所以要按机器的种类说清后果
// (移除语义写在确认页上):
//  · 咕咕 server:那台机器上你的账号被退出登录、从列表消失;别人不受影响;离线时照样生效、它回来就退出。
//  · 别的电脑:只是从列表消失,那台电脑再打开咕咕会回来 —— 如实说,❌ 假装它被踢下线了。
// 有你的智能体在上面时,必须显式勾选「连同它们一起删除」才放行(agent 无法脱离机器存在)。

/** Show which agents are bound to the device before removing it. */
function BoundAgentsConfirm({
  state,
  onCascadeChange,
  removesVersion = false,
}: {
  state: BoundAgentsState
  onCascadeChange: (value: boolean) => void
  removesVersion?: boolean
}) {
  const { t } = useTranslation('settings')
  const { theme } = useTheme()
  if (state.loading) return <AskText>{t('devices.checkingAgents')}</AskText>
  if (state.agents.length === 0) return null
  const countKey = removesVersion ? 'devices.remove.version.boundAgents' : 'devices.boundAgents'
  return (
    <>
      <AskText>{t(countKey, { count: state.agents.length })}</AskText>
      <div className="flex max-h-40 shrink-0 flex-col gap-1 overflow-y-auto rounded-[var(--radius-control)] bg-[var(--muted)] px-3 py-2">
        {state.agents.map((agent) => (
          <div key={agent.id} className="shrink-0 truncate text-[var(--fg)]">{agent.display_name}</div>
        ))}
      </div>
      <label className="gg-askbox-check cursor-pointer">
        <SessionUiTheme theme={theme}><Checkbox checked={state.cascadeChecked} onCheckedChange={onCascadeChange} /></SessionUiTheme>
        <span className="min-w-0">{t('devices.cascadeConfirm', { count: state.agents.length })}</span>
      </label>
    </>
  )
}

export function DeviceRemoveDialog({
  device,
  removesVersion = false,
  model,
  agents,
  onCascadeChange,
  removing,
  failed,
  onCancel,
  onConfirm,
  replacedBy = null,
}: {
  device: Device
  removesVersion?: boolean
  /** The online row this one may have been replaced by: said again here, with what goes with it. */
  replacedBy?: Device | null
  model: DeviceRowModel
  agents: BoundAgentsState
  onCascadeChange: (value: boolean) => void
  removing: boolean
  failed: string
  onCancel: () => void
  onConfirm: () => void
}) {
  const { t } = useTranslation('settings')
  const scope = removesVersion ? 'devices.remove.version' : 'devices.remove'
  const target = { name: device.label, version: deviceVersionLabel(device.tier, t) }
  const consequence =
    model.kind === 'server' ? t(`${scope}.server`)
      : model.kind === 'cloud' ? t(`${scope}.cloud`)
        : t(`${scope}.desktop`)
  return (
    <AskSheet
      onClose={onCancel}
      desktopMaxHeight="80vh"
      ariaLabel={t(`${scope}.label`, target)}
      testId="settings-device-remove-dialog"
      zIndex="var(--z-settings-modal)"
      title={t(`${scope}.title`, target)}
      actions={<>
        <Button onClick={onCancel}>{t('devices.cancel')}</Button>
        <Button variant="danger" disabled={removing || boundAgentsBlock(agents)} onClick={onConfirm}>
          {removing ? t('devices.remove.removing') : t(`${scope}.confirm`)}
        </Button>
      </>}
    >
      {!removesVersion && device.tier && <AskText tone="fg">{t('devices.configurations')}  {deviceVersionLabel(device.tier,t)}</AskText>}
      {replacedBy && <AskText tone="fg" data-testid="settings-device-remove-replaced">{t('devices.replaced.confirm', { name: replacedBy.label })}</AskText>}
      <AskText>{consequence}</AskText>
      {replacedBy && <AskText>{t('devices.replaced.cascade')}</AskText>}
      {model.kind === 'server' && !device.is_online && <AskText>{t(`${scope}.serverOffline`)}</AskText>}
      {model.kind === 'server' && model.connection.via === 'ssh' && <AskText>{t(`${scope}.sshNote`)}</AskText>}
      <BoundAgentsConfirm state={agents} onCascadeChange={onCascadeChange} removesVersion={removesVersion} />
      {failed && <AskText tone="danger">{failed}</AskText>}
    </AskSheet>
  )
}
