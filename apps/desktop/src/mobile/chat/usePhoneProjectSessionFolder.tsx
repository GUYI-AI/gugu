import { useMemo, useState, useSyncExternalStore, type RefObject } from 'react'
import { reaction } from 'mobx'
import { useTranslation } from 'react-i18next'
import { useDevicesStore } from '@/store/devicesContext'
import { accountProjectsStore } from '@/session/renderer/features/projects/stores/account-projects-store'
import { takeGroupCreationFolder } from '@renderer/features/sessions/group-agent-folder'
import { ProjectFolderCard, type FolderCardHeader } from '@renderer/features/projects/components/main-panel/project-folder-card'
import type { ProjectFoldersState, ShownFolder } from '@renderer/features/projects/components/main-panel/project-folders'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { projectRpcOn } from '../partners/projectRpc'
import { sessionFoldersOfChat, type ChatSessionFolders } from './phoneSessionFolders'
import { usePhoneFolderAttach } from './usePhoneFolderAttach'

type PhoneProjectFolderOptions = {
  header?: FolderCardHeader & { name: string }
  onChosen?: (folder: ShownFolder) => void
  onAddMachine?: () => void
}

const subscribeAccountStatus = (listener: () => void) => reaction(() => accountProjectsStore.status, listener)

/** The project group's selected folder determines the existing creation form's execution target. */
export function usePhoneProjectSessionFolder(chatId: string | undefined, options: PhoneProjectFolderOptions = {}) {
  const { t } = useTranslation('mobileCreateControls')
  const { devices, refresh, loading: devicesLoading, error: devicesError } = useDevicesStore()
  const accountStatus = useSyncExternalStore(subscribeAccountStatus, () => accountProjectsStore.status)
  const ready = accountStatus === 'ready' && !devicesLoading
  const { label: machineLabel, isHome } = useMachineLabel()
  const accountList = useSyncExternalStore(accountProjectsStore.subscribe, () => accountProjectsStore.projects)
  const headerName = options.header?.name
  const accountProject = useMemo<ChatSessionFolders | null>(() => {
    if (!chatId) return null
    return sessionFoldersOfChat(accountList.find(one => one.chatId === chatId), devices, { label: machineLabel, isHome })
      ?? (headerName ? { chatId, rowId: chatId, name: headerName, memberIds: [], folders: [], homeOf: () => undefined } : null)
  }, [chatId, accountList, devices, machineLabel, isHome, headerName])
  const attach = usePhoneFolderAttach(accountProject, devices, refresh)
  const project = useMemo(() => {
    if (!accountProject) return null
    const added = attach.added.map(item => item.folder)
    return {
      ...accountProject,
      memberIds: [...new Set([...accountProject.memberIds, ...added.map(folder => folder.projectId)])],
      folders: [...new Map([...accountProject.folders, ...added].map(folder => [folder.workspaceId, folder])).values()],
      homeOf: (id: string) => attach.added.find(item => item.folder.projectId === id)?.home ?? accountProject.homeOf(id),
    }
  }, [accountProject, attach.added])
  const [chosenId, setChosenId] = useState<string | null>(() => !options.header && chatId ? takeGroupCreationFolder(chatId)?.workspaceId ?? null : null)
  const [anchor, setAnchor] = useState<RefObject<HTMLButtonElement | null> | null>(null)
  if (!project) return null
  const chosen = project.folders.find(folder => folder.workspaceId === chosenId) ?? null
  const home = chosen ? project.homeOf(chosen.projectId) : undefined
  const device = home && devices.find(row => row.device_id === home.deviceId)
  const machine: CreateMachine | undefined = chosen && home && device
    ? { device, localProjectId: home.localProjectId, path: chosen.path, available: home.machine.online } : undefined
  const closePicker = () => setAnchor(null)
  const folderState: ProjectFoldersState = {
    folders: ready ? project.folders : null,
    loadError: accountStatus === 'error' || !!devicesError,
    unanswered: [],
    chosen,
    fresh: attach.fresh,
    choose: (workspaceId) => {
      const folder = project.folders.find((candidate) => candidate.workspaceId === workspaceId)
      if (folder) { setChosenId(folder.workspaceId); closePicker(); options.onChosen?.(folder) }
    },
    reload: () => { void accountProjectsStore.refresh(); void refresh() },
    attach: async (id, path) => {
      const device = devices.find((row) => row.device_id === project.homeOf(id)?.deviceId)
      if (!device) return { ok: false, error: { type: 'rpc-failed', message: 'project machine not found' } }
      const result = await projectRpcOn(device).projects.attachProjectFolder(id, path)
      if (!result.success) return { ok: false, error: result.error }
      await refresh()
      return { ok: true, folder: result.data }
    },
    detach: async (folder) => {
      const device = devices.find((row) => row.device_id === project.homeOf(folder.projectId)?.deviceId)
      if (!device) throw new Error('project machine not found')
      const result = await projectRpcOn(device).projects.detachProjectFolder(folder.projectId, folder.workspaceId)
      if (!result.success) throw new Error(result.error.message)
      attach.remove(folder.workspaceId)
      await refresh()
      return true
    },
  }
  const renderCard = (floating: boolean) => <ProjectFolderCard
    projectId={project.rowId} projectName={project.name} folders={folderState}
    header={floating ? undefined : options.header} memberIds={project.memberIds}
    machines={[...new Set(project.memberIds.map((id) => project.homeOf(id)?.deviceId ?? null))]}
    machineOf={(deviceId) => project.memberIds.map((id) => project.homeOf(id)).find((home) => home?.deviceId === deviceId)?.machine ?? { label: '', online: false, kind: 'computer' }}
    attachMachines={ready ? attach.attachMachines : []} onAttach={attach.onAttach} onAddMachine={options.onAddMachine}
    onDropFolder={() => undefined} floating={floating} touch
  />
  return {
    machine,
    inlineCard: <>{attach.picker}{renderCard(false)}</>,
    control: { open: anchor !== null, onFolder: setAnchor },
    overlay: <>{attach.picker}{anchor && <PhoneComposerSheet open anchor={anchor} title={t('project')}
      testId="phone-task-folder-card" onClose={closePicker}>{renderCard(true)}</PhoneComposerSheet>}</>,
  }
}
