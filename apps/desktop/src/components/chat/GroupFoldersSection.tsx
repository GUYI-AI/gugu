import { useState } from 'react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import { Folder, FolderPlus, X } from '@/lib/icons'
import { useMobileShell } from '@/hooks/useMobileShell'
import { groupMountCounts, mountFolder, unmountFolder, useGroupMounts, type GroupMount } from '@/lib/groups/groupMounts'
import { useReplica } from '@/lib/replica'
import { useAuth } from '@/store/auth'
import { useChatStore } from '@/store/chatContext'
import { useDevicesStore } from '@/store/devicesContext'
import { rpc } from '@renderer/lib/ipc'
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store'
import { DetailsGroupTitle, DetailsList, DetailsRow } from '../details/DetailsParts'
import { IconButton } from '../ui/IconButton'
import { Unknown } from '../ui/Unknown'

/**
 * A group's folders, always shown (also with none): the folders I mounted on it (device + path, ✕ unmounts), 挂文件夹
 * (one of my computers → that computer's folder picker → mounted), and how many folders each other member mounted.
 * Mounting changes nothing else about the group. A private chat shows the same section (a DM is a group with the same
 * code). The phone only reads.
 */
export const GroupFoldersSection = observer(function GroupFoldersSection({ chatId }: { chatId: string }) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const { user } = useAuth()
  const { identitiesById } = useChatStore('identitiesById')
  const { devices } = useDevicesStore()
  const mounts = useGroupMounts(chatId)
  const counts = useReplica(groupMountCounts, [chatId])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const label = (deviceId: string) => devices.find((device) => device.device_id === deviceId)?.label ?? deviceId
  const run = async (change: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try { await change() } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) } finally { setBusy(false) }
  }
  const add = (deviceId: string, local: boolean) => run(async () => {
    setChoosing(false)
    if (!local && remoteHostsStore.connectionState(deviceId) === 'asleep' && !await remoteHostsStore.wakeCloudComputer(deviceId)) {
      throw new Error(t('group.folders.asleep', { device: label(deviceId) }))
    }
    const path = local
      ? await rpc.app.openSelectDirectoryDialog({ title: t('group.folders.add'), message: t('group.folders.pickMessage') })
      : await remoteHostsStore.pickFolder(deviceId, '~')
    if (path) await mountFolder({ deviceId, chatId, path })
  })
  const remove = (mount: GroupMount) => run(() => unmountFolder({ deviceId: mount.deviceId, chatId, path: mount.path }))
  // Other members' counts are drawn once read; nothing is said about them before (no count is not "none").
  const others = counts.state === 'value' ? counts.value.filter((count) => count.userId !== user?.id && count.folderCount > 0) : null
  return (
    <div data-testid="group-folders">
      <DetailsGroupTitle>{t('group.folders.title')}</DetailsGroupTitle>
      <DetailsList>
        {mounts.state === 'value'
          ? mounts.value.map((mount) => (
            <DetailsRow key={`${mount.deviceId}\u0000${mount.path}`} icon={<Folder />} label={label(mount.deviceId)} testId="group-folder-row"
              end={<span className="flex min-w-0 items-center gap-1">
                <span className="min-w-0 truncate" title={mount.path}>{mount.path}</span>
                {mobile ? null : <IconButton size="sm" aria-label={t('group.folders.remove')} disabled={busy} onClick={() => void remove(mount)}
                  className="shrink-0"><X /></IconButton>}
              </span>} />
          ))
          : <DetailsRow icon={<Folder />} label={t('group.folders.title')} end={mounts.state === 'error' ? t('group.folders.readFailed') : <Unknown className="w-[6ch]" />} />}
        {mounts.state === 'value' && mounts.value.length === 0 ? <DetailsRow icon={<Folder />} label={t('group.folders.none')} /> : null}
        {others?.map((count) => (
          <DetailsRow key={count.userId} icon={<Folder />} label={identitiesById[count.userId]?.display_name ?? count.userId}
            end={t('group.folders.memberCount', { count: count.folderCount })} />
        ))}
        {mobile ? null : <DetailsRow icon={<FolderPlus />} label={t('group.folders.add')} testId="group-folder-add" disabled={busy}
          onClick={() => setChoosing((open) => !open)} />}
        {choosing ? devices.map((device) => (
          <DetailsRow key={device.device_id} icon={<span className="w-4" />} label={device.label} testId="group-folder-device"
            disabled={busy || !device.is_online} onClick={() => void add(device.device_id, device.is_current_device === true)} />
        )) : null}
      </DetailsList>
      {error ? <p role="alert" className="mb-3 px-1 text-[length:var(--font-caption)] text-[var(--danger-fg)]">{error}</p> : null}
    </div>
  )
})
