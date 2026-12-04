import { useState } from 'react'
import type { TFunction } from 'i18next'
import { groupFolderMachines } from '@/lib/groups/groupFolderView'
import { useGroupMounts } from '@/lib/groups/groupMounts'
import { refreshFailure } from '@/lib/replica'
import { useDevicesStore } from '@/store/devicesContext'
import { Unknown } from '../ui/Unknown'
import type { useSettingsPages } from './useSettingsPages'

export function useGroupFolderDetails({ chatId, page, push, t }: Pick<ReturnType<typeof useSettingsPages>, 'page' | 'push'> & {
  chatId: string
  t: TFunction<'messaging'>
}) {
  const [error, setError] = useState<string | null>(null)
  const mounts = useGroupMounts(page === 'main' || page === 'folders' ? chatId : null)
  const { devices } = useDevicesStore()
  const openFolders = () => {
    setError(null)
    push('folders')
  }
  const folderSummary = () => {
    if (mounts.state === 'unknown') return <Unknown className="w-[6ch]" />
    if (mounts.state === 'error') return t('group.folders.readFailed')
    if (!mounts.value.length) return t('group.folders.none')
    const machines = groupFolderMachines(devices, null)
    const deviceCount = new Set(mounts.value.map(mount => machines.keyOf(mount.deviceId))).size
    return t('group.folders.summary', {
      devices: t('group.folders.deviceCount', { count: deviceCount }),
      folders: t('group.folders.folderCount', { count: mounts.value.length }),
    })
  }
  return {
    mounts,
    summary: page === 'main' ? folderSummary() : null,
    open: openFolders,
    error: page === 'folders' ? error ?? (refreshFailure(mounts) && t('group.folders.readFailed')) : null,
    setError,
  }
}
