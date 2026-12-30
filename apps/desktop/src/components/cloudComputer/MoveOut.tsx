import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CloudComputerError } from '@gugu/core/cloud/cloudComputer'
import { Button } from '@/components/ui/Button'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { wakeCloudComputer } from '@/lib/devices/cloudComputer'
import type { CloudComputerData } from './data'
import { day } from './words'

function isCurrentMachine({ view, snapshot, billing }: CloudComputerData) {
  return view.kind === 'computer' && snapshot.plan && snapshot.deviceId && billing.mine?.machineId && snapshot.state !== 'none'
    && (!snapshot.deleteTarget || snapshot.deleteTarget.machineId === billing.mine.machineId)
}

/** An accepted wake only grants temporary access. It says nothing about files reaching this device. */
export function MoveOut({ data }: { data: CloudComputerData }) {
  const { t } = useTranslation('cloudComputers')
  const [state, setState] = useState<'idle' | 'pending' | 'retrieve' | 'exhausted' | 'failed'>('idle')
  const { view, snapshot, billing } = data
  if (!isCurrentMachine(data) || view.kind !== 'computer' || !billing.mine) return null
  const stopped = view.trouble === 'gone' || view.trouble === 'out'
  // The controller exposes both paused and archived machines as asleep.
  const available = stopped && snapshot.state === 'asleep'
  if (!available && state === 'idle') return null
  async function request() {
    if (!available || state === 'pending') return
    setState('pending')
    try {
      await wakeCloudComputer({ purpose: 'move_out' })
      setState('retrieve')
    } catch (error) {
      setState(error instanceof CloudComputerError && error.code === 'exit_time_used' ? 'exhausted' : 'failed')
    }
  }
  return <SettingsGroup>
    <SettingsRow stack="wrap" title={t('moveOut.title')}
      description={<span role={state === 'failed' || state === 'exhausted' ? 'alert' : 'status'}>
        {t(state === 'idle' ? 'moveOut.hint' : `moveOut.${state}`)}
        {view.trouble === 'out' && billing.mine.filesUntil && <><br />{t('manage.expiredNoteNoBuy', { date: day(billing.mine.filesUntil) })}</>}
      </span>}
      control={available && state !== 'retrieve' && state !== 'exhausted'
        ? <Button size="sm" disabled={state === 'pending'} data-testid="cloud-computer-move-out" onClick={() => void request()}>
          {t('moveOut.action')}</Button> : undefined} />
  </SettingsGroup>
}
