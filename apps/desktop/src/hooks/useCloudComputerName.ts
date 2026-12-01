import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { isCloudComputer } from '../lib/cloudComputerDevice'
import { useShellIdentity } from '../lib/shellIdentity'
import { cloudSnapshotOf, useCloudComputer } from '../lib/cloudComputer'

/**
 * What the cloud computer is called where people see it (owner 10-15: never its host name): the name of the agent that
 * lived there for an account that had the personal assistant, else 「你的咕咕」.
 */
export function useCloudComputerName(): string {
  const { t } = useTranslation('settings')
  return useShellIdentity()?.retiredAssistant?.display_name ?? t('devices.cloud.assistant')
}

/**
 * Devices as shown to people: the cloud computer carries its shown name. Only the name changes — places that group or
 * filter by device (contacts, usage) still find its section, under that name.
 */
export function useDisplayDevices(devices: readonly Device[]): Device[] {
  const cloudComputer = useCloudComputer()
  const cloudId = cloudSnapshotOf(cloudComputer)?.deviceId ?? null
  const name = useCloudComputerName()
  return useMemo(
    () => devices.map((device) => (isCloudComputer(device, cloudId) && device.label !== name ? { ...device, label: name } : device)),
    [devices, cloudId, name],
  )
}
