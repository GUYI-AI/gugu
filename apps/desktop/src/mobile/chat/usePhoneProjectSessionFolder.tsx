import { useMemo, useState, useSyncExternalStore, type RefObject } from 'react'
import { reaction } from 'mobx'
import { useTranslation } from 'react-i18next'
import { useDevicesStore, type DevicesContextValue } from '@/store/devicesContext'
import { accountProjectsStore } from '@/session/renderer/features/projects/stores/account-projects-store'
import { takeGroupCreationFolder } from '@renderer/features/sessions/group-agent-folder'
import { ProjectFolderCard, type FolderCardHeader } from '@renderer/features/projects/components/main-panel/project-folder-card'
import type { ProjectFoldersState } from '@renderer/features/projects/components/main-panel/project-folders'
import type { CreateMachine } from '../../components/session-watch/create-target'
import { useMachineLabel } from '../../components/session-watch/useMachineLabel'
import { PhoneComposerSheet } from '../composer/PhoneComposerControls'
import { projectRpcOn } from '../partners/projectRpc'
import { sessionFoldersOfChat, type ChatSessionFolders } from './phoneSessionFolders'
import { usePhoneFolderAttach } from './usePhoneFolderAttach'

type PhoneProjectFolderOptions = {
  header?: FolderCardHeader & { name: string }
  onChosen?: (folder: import('@renderer/features/projects/components/main-panel/project-folders').ShownFolder) => void
  onAddMachine?: () => void
}

const subscribeAccountStatus = (listener: () => void) => reaction(() => accountProjectsStore.status, listener)

/** The project group's selected folder determines the existing creation form's execution target. */
export function usePhoneProjectSessionFolder(chatId: string | undefined, options: PhoneProjectFolderOptions = {}) {
  const { t } = useTranslation('mobileCreateControls')
  const { devices, refresh, loading: devicesLoading, error: devicesError } = useDevicesStore()
  const accountStatus = useSyncExternalStore(subscribeAccountStatus, () => accountProjectsStore.status)
  const ready = accountStatus === 'ready' && !devicesLoading
  const loadError = accountStatus === 'error' || !!devicesError
  const { label: machineLabel, isHome } = useMachineLabel()
  const accountList = useSyncExternalStore(accountProjectsStore.subscribe, () => accountProjectsStore.projects)
  const headerName = options.header?.name
  const accountProject = useMemo(
    () => phoneProjectSessionFolders(chatId, accountList, devices, { label: machineLabel, isHome }, headerName),
    [chatId, accountList, devices, machineLabel, isHome, headerName],
  )
  const attach = usePhoneFolderAttach(accountProject, devices, refresh)
  const project = useMemo(() => withAttachedPhoneFolders(accountProject, attach.added), [accountProject, attach.added])
  const [chosenId, setChosenId] = useState<string | null>(() => !options.header && chatId ? takeGroupCreationFolder(chatId)?.workspaceId ?? null : null)
  const [anchor, setAnchor] = useState<RefObject<HTMLButtonElement | null> | null>(null)
  const chosen = project?.folders.find(folder => folder.workspaceId === chosenId) ?? null
  const machine = chosenProjectMachine(project, chosen, devices)

  const folderState = phoneProjectFolderState(project, {
    devices, ready, loadError, chosen, attach, setChosenId, closePicker: () => setAnchor(null), onChosen: (folder) => options.onChosen?.(folder), refresh,
  })

  const renderCard = (floating: boolean) => renderPhoneProjectFolderCard(project, folderState, { attach, options, floating, ready })
  const folderPickerOpen = !!anchor && !!project && !!folderState
  const overlay = <>{attach.picker}{folderPickerOpen ? (
    <PhoneComposerSheet open anchor={anchor ?? undefined} title={t('project')} testId="phone-task-folder-card"
      onClose={() => setAnchor(null)}>{renderCard(true)}</PhoneComposerSheet>
  ) : null}</>

  return project ? {
    machine,
    inlineCard: <>{attach.picker}{renderCard(false)}</>,
    control: { open: folderPickerOpen, onFolder: setAnchor },
    overlay,
  } : null
}

function phoneProjectSessionFolders(
  chatId: string | undefined,
  accountList: typeof accountProjectsStore.projects,
  devices: DevicesContextValue['devices'],
  machineLabels: Parameters<typeof sessionFoldersOfChat>[2],
  headerName: string | undefined,
): ChatSessionFolders | null {
  if (!chatId) return null
  return sessionFoldersOfChat(accountList.find((one) => one.chatId === chatId), devices, machineLabels)
    ?? (headerName ? { chatId, rowId: chatId, name: headerName, memberIds: [], folders: [], homeOf: () => undefined } : null)
}

function withAttachedPhoneFolders(
  accountProject: ChatSessionFolders | null,
  added: ReturnType<typeof usePhoneFolderAttach>['added'],
): ChatSessionFolders | null {
  return accountProject ? {
    ...accountProject,
    memberIds: [...new Set([...accountProject.memberIds, ...added.map((item) => item.folder.projectId)])],
    folders: [...new Map([...accountProject.folders, ...added.map((item) => item.folder)].map((folder) => [folder.workspaceId, folder])).values()],
    homeOf: (id: string) => added.find((item) => item.folder.projectId === id)?.home ?? accountProject.homeOf(id),
  } : null
}

function chosenProjectMachine(
  project: ChatSessionFolders | null,
  chosen: ProjectFoldersState['chosen'],
  devices: DevicesContextValue['devices'],
): CreateMachine | undefined {
  const home = chosen ? project?.homeOf(chosen.projectId) : undefined
  const device = devices.find(row => row.device_id === home?.deviceId)
  return device && home && chosen
    ? { device, localProjectId: home.localProjectId, path: chosen.path, available: home.machine.online }
    : undefined
}

function phoneProjectFolderState(project: ChatSessionFolders | null, {
  devices, ready, loadError, chosen, attach, setChosenId, closePicker, onChosen, refresh,
}: {
  devices: DevicesContextValue['devices']
  ready: boolean
  loadError: boolean
  chosen: ProjectFoldersState['chosen']
  attach: ReturnType<typeof usePhoneFolderAttach>
  setChosenId: (id: string) => void
  closePicker: () => void
  onChosen: NonNullable<PhoneProjectFolderOptions['onChosen']>
  refresh: DevicesContextValue['refresh']
}): ProjectFoldersState | null {
  return project ? {
    folders: ready ? project.folders : null,
    loadError,
    unanswered: [],
    chosen,
    fresh: attach.fresh,
    choose: (workspaceId) => {
      const folder = project.folders.find((candidate) => candidate.workspaceId === workspaceId)
      if (folder) { setChosenId(folder.workspaceId); closePicker(); onChosen(folder) }
    },
    reload: () => { void accountProjectsStore.refresh(); void refresh() },
    // 挂文件夹由同一张卡的机器菜单进入 RemoteFolderPicker。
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
  } : null
}

function renderPhoneProjectFolderCard(project: ChatSessionFolders | null, folderState: ProjectFoldersState | null, {
  attach, options, floating, ready,
}: {
  attach: ReturnType<typeof usePhoneFolderAttach>
  options: Pick<PhoneProjectFolderOptions, 'header' | 'onAddMachine'>
  floating: boolean
  ready: boolean
}) {
  return project && folderState ? <ProjectFolderCard
    projectId={project.rowId} projectName={project.name} folders={folderState}
    header={floating ? undefined : options.header} memberIds={project.memberIds}
    machines={[...new Set(project.memberIds.map((id) => project.homeOf(id)?.deviceId ?? null))]}
    machineOf={(deviceId) => project.memberIds.map((id) => project.homeOf(id)).find((home) => home?.deviceId === deviceId)?.machine ?? { label: '', online: false, kind: 'computer' }}
    attachMachines={ready ? attach.attachMachines : []} onAttach={attach.onAttach} onAddMachine={options.onAddMachine}
    onDropFolder={() => undefined} floating={floating} touch
  /> : null
}
