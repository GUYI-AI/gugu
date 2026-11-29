import { useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'
import { Avatar } from '@/components/Avatar'
import type { AgentDirectory } from '@/lib/agentDirectories'
import { ListRow } from '@/components/ui/ListRow'
import { Check, Folder } from '@/lib/icons'
import { useDevicesStore } from '@/store/devicesContext'
import { useChatStore } from '@/store/chatContext'
import { basenameFromAnyPath, shortHome } from '@shared/path-name'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { usePhoneChatDirectories } from './phoneTaskFolders'

const folderKey = (folder: AgentDirectory) => `${folder.deviceId}\u0000${folder.path}`
const AVATARS_SHOWN = 3

/**
 * A chat's folders in the phone's new-task form: the working directories of my agents there, each tagged with its
 * device and showing the agents working in it. A chosen folder is where the task starts (its machine, and that path
 * as the directory); none chosen (the default) = the form's own device choice, a task workspace there. No directory of
 * mine there = null.
 */
export function usePhoneProjectTaskFolder(chatId: string | undefined) {
  const { t } = useTranslation('mobileCreateControls')
  const { devices, phones } = useDevicesStore()
  const { identitiesById } = useChatStore('identitiesById')
  const { label: machineLabel } = useMachineLabel()
  const folders = usePhoneChatDirectories(chatId)
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<RefObject<HTMLButtonElement | null> | null>(null)
  if (!chatId || folders.length === 0) return null
  const deviceOf = (deviceId: string) => devices.find((row) => row.device_id === deviceId) ?? phones?.find((row) => row.device_id === deviceId)
  const chosen = folders.find((folder) => folderKey(folder) === chosenKey) ?? null
  const device = chosen ? deviceOf(chosen.deviceId) : undefined
  const machine: CreateMachine | undefined = device && chosen
    ? { device, localProjectId: null, path: chosen.path, available: deviceAcceptsWork(device) }
    : undefined
  const open = !!anchor
  const overlay = open ? (
    <PhoneComposerSheet open anchor={anchor ?? undefined} title={t('folder')} testId="phone-task-folder-card" onClose={() => setAnchor(null)}>
      <div className="flex flex-col py-1">
        <ListRow mobile data-testid="phone-task-folder-none" title={t('folderNone')} selected={chosen === null}
          onClick={() => { setChosenKey(null); setAnchor(null) }} leading={<Folder className="size-4" />}
          trailing={chosen === null ? <Check className="size-4" /> : null} />
        {folders.map((folder) => {
          const row = deviceOf(folder.deviceId)
          const more = folder.agentIds.length - AVATARS_SHOWN
          return (
            <ListRow key={folderKey(folder)} mobile data-testid="phone-task-folder" title={basenameFromAnyPath(folder.path) || folder.path}
              selected={chosenKey === folderKey(folder)} onClick={() => { setChosenKey(folderKey(folder)); setAnchor(null) }}
              leading={<Folder className="size-4" />}
              subtitle={`${row ? machineLabel(row) : folder.deviceId}: ${shortHome(folder.path)}`}
              trailing={<span className="flex items-center -space-x-1">
                {folder.agentIds.slice(0, AVATARS_SHOWN).map((id) => (
                  <Avatar key={id} seed={id} name={identitiesById[id]?.display_name ?? ''} avatarUrl={identitiesById[id]?.avatar} size="xs" isAgent still />
                ))}
                {more > 0 ? <small className="pl-2 text-foreground-muted">{`+${more}`}</small> : null}
                {chosenKey === folderKey(folder) ? <Check className="ml-2 size-4" /> : null}
              </span>} />
          )
        })}
      </div>
    </PhoneComposerSheet>
  ) : null
  return { machine, control: { open, onFolder: setAnchor }, overlay }
}
