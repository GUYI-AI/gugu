import { useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { deviceAcceptsWork } from '@gugu/core/cloud/cloudComputer'
import { Avatar } from '@/components/Avatar'
import type { AgentDirectory } from '@/lib/agentDirectories'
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
 * device and showing the agents working in it. The chosen folder is where the task starts (its machine, and that path
 * as the directory). No directory of mine there = null.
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
    <PhoneComposerSheet open anchor={anchor ?? undefined} title={t('project')} testId="phone-task-folder-card" onClose={() => setAnchor(null)}>
      <div className="flex flex-col py-1">
        {folders.map((folder) => {
          const row = deviceOf(folder.deviceId)
          const more = folder.agentIds.length - AVATARS_SHOWN
          return (
            <button key={folderKey(folder)} type="button" data-testid="phone-task-folder" title={folder.path}
              className="flex min-h-11 w-full min-w-0 items-center gap-2 px-4 text-left"
              onClick={() => { setChosenKey(folderKey(folder)); setAnchor(null) }}>
              <Folder className="size-4 shrink-0" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{basenameFromAnyPath(folder.path) || folder.path}</span>
                <small className="truncate text-foreground-muted">{`${row ? machineLabel(row) : folder.deviceId} · ${shortHome(folder.path)}`}</small>
              </span>
              <span className="flex shrink-0 items-center -space-x-1">
                {folder.agentIds.slice(0, AVATARS_SHOWN).map((id) => (
                  <Avatar key={id} seed={id} name={identitiesById[id]?.display_name ?? ''} avatarUrl={identitiesById[id]?.avatar} size="xs" isAgent still />
                ))}
                {more > 0 ? <small className="pl-1.5 text-foreground-muted">{`+${more}`}</small> : null}
              </span>
              {chosenKey === folderKey(folder) ? <Check className="size-4 shrink-0" /> : <span className="size-4 shrink-0" />}
            </button>
          )
        })}
      </div>
    </PhoneComposerSheet>
  ) : null
  return { machine, control: { open, onFolder: setAnchor }, overlay }
}
