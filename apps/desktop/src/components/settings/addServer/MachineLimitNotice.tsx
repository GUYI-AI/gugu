import { resourceOfferLabel } from '@/lib/usage/resourceOffer'
import { formatRelativeTime } from '@/lib/relativeTime'
import { resourceUsage } from '@/lib/usage/resources'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { MachineLimitRefusal } from '@gugu/core/cloud/machineLimit'
import { deviceMachines } from '@gugu/core/shared/deviceMachines'
import { useReplica } from '../../../lib/replica'
import { messageForUser } from '../../../lib/userFacingError'
import { useDevicesStore } from '../../../store/devicesContext'
import { Button } from '../../ui/Button'
import { useDeviceRemoval } from '../useDeviceRemoval'
import { InlineAction } from './InlineAction'
import { machineLimitCheck } from './machineLimitReplicas'
import { accountCannotPurchase } from '@/lib/billing/purchaseFact'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { useResourcePricing } from '@/lib/usage/useResourcePricing'
import '../../usage/creation-capacity.css'

function machineLimitText(t: (key: string, values?: Record<string, unknown>) => string, refusal: MachineLimitRefusal | null): string {
  if (!refusal) return t('devices.addServer.machineLimit.unknown')
  return refusal.message ?? t(`devices.addServer.machineLimit.${refusal.limit}`, { used: refusal.used, max: refusal.max })
}

export function MachineLimitNotice({
  refusal,
  onUpgrade,
  onRemoveMachine,
  onAvailable,
}: {
  refusal: MachineLimitRefusal | null
  onUpgrade?: () => void
  onRemoveMachine?: () => void
  onAvailable?: () => void
}) {
  const { t } = useTranslation('settings')
  const { t: copy } = useTranslation('messaging')
  const pricing = useResourcePricing()
  const { translate } = useSessionMessages()
  const { devices, phones } = useDevicesStore()
  const machines = useMemo(() => deviceMachines([...devices, ...(phones ?? [])]), [devices, phones])
  // The attempted machine: the refusal is checked again after each removal made here.
  const attempt: [string, 'ssh' | 'tunnel'] | null = refusal ? [refusal.machine_id, refusal.via] : null
  const check = useReplica(machineLimitCheck, attempt)
  const recheck = () => { if (attempt) void machineLimitCheck.refresh(...attempt) }
  const { canRemoveDevices, openRemoveDevices, dialogs } = useDeviceRemoval(machines, {
    onRemoved: () => { recheck(); void resourceUsage.refresh(null) },
  })
  const current = check.state === 'value' ? check.value : refusal
  const error = check.state === 'error' ? messageForUser(check.error) : check.state === 'value' && check.error ? messageForUser(check.error) : ''
  // A personal subscription may not increase this limit. Follow the server's
  // guidance whenever it supplied a specific remedy.
  const upgrade = current?.message ? undefined : onUpgrade
  const available = check.state === 'value' && check.value === null && !error
  const offer = current?.message && current.limit === 'total' && pricing
  const line = available ? t('devices.addServer.machineLimit.available') : machineLimitText(t, current)

  return (
    <div data-testid="add-server-machine-limit">
      <div className="gg-creation-limit" role={available ? 'status' : 'alert'}>
        {offer && pricing ? <>
          {line.replace(/[。.]$/, '')}{copy('capacity.or')}
          <a className="gg-creation-action" href={pricing} target="_blank" rel="noreferrer">{copy('capacity.team', { label: resourceOfferLabel() })}</a>{copy('capacity.end')}
        </> : line}
        {!available && !current?.message && (upgrade || onRemoveMachine) && (
          <>
            {' '}
            {upgrade && (
              <InlineAction onClick={upgrade} testId="add-server-machine-limit-upgrade">
                {t('devices.addServer.machineLimit.upgrade')}
              </InlineAction>
            )}
            {upgrade && onRemoveMachine && t('devices.addServer.machineLimit.or')}
            {onRemoveMachine && (
              <InlineAction onClick={onRemoveMachine} testId="add-server-machine-limit-remove">
                {t('devices.addServer.machineLimit.remove')}
              </InlineAction>
            )}
            {t('devices.addServer.machineLimit.end')}
          </>
        )}
        {!available && !current?.message && accountCannotPurchase() && <>{' '}{translate('cannotBuy.contactAdmin')}</>}
        {available && onAvailable && <>{' '}<InlineAction onClick={onAvailable}>{t('devices.addServer.machineLimit.continue')}</InlineAction></>}
      </div>
      {error ? (
        <div role="alert" className="mt-2 text-[var(--danger-fg)]">
          {error}{' '}<InlineAction onClick={recheck}>{t('devices.retry')}</InlineAction>
        </div>
      ) : current && current.machines.length > 0 && (
        <ul className="gg-archive-candidates" aria-label={t('devices.addServer.machineLimit.occupants')}>
          {current.machines.map((machine) => {
            const local = machines.find(item => item.configurations.some(device => machine.device_ids.includes(device.device_id)))?.device
            const seen = local && formatRelativeTime(local.last_seen_at, { mode: 'elapsed', dateAfterDays: 30 })
            return (
              <li key={machine.machine_id} data-machine-id={machine.machine_id}>
                <span>{machine.label}</span>
                {local?.is_online ? <small>{t('devices.online')}</small> : seen && <small>{t('devices.lastSeen', { time: seen })}</small>}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!canRemoveDevices(machine.device_ids)}
                  onClick={() => openRemoveDevices(machine.device_ids)}
                  aria-label={t('devices.remove.label', { name: machine.label })}
                >
                  {copy('capacity.remove')}
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {dialogs}
    </div>
  )
}
