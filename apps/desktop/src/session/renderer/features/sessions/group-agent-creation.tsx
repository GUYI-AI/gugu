import { useEffect, useRef, useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { ArrowLeft, ChevronDown, Folder, Monitor, Plus, X } from '@/lib/icons';
import { DropdownMenu, MenuItem, MenuSearch, MenuSeparator } from '@/components/ui/Menu';
import { readComposerVerbChat, setComposerVerb, takeComposerCarry, useComposerVerb, useComposerVerbRequest } from '@/lib/composerVerbBridge';
import { useReplica } from '@/lib/replica';
import { rpc } from '@renderer/lib/ipc';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { machineLibraryHost } from '@renderer/features/library/library-host';
import { Button } from '@/components/ui/Button';
import { useEnsureMounted } from '@renderer/features/projects/hooks/use-ensure-mounted';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';
import { useProjectFolders } from '@renderer/features/projects/components/main-panel/project-folders';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { toast } from '@renderer/lib/hooks/use-toast';
import { composerDrafts } from './composer-drafts';
import { implicitSessionHome } from './implicit-session-home-project';
import { ComposerEmptyHero, NewSessionComposer } from './new-session-page';
import { ComposerTray } from './composer-tray';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName, sessionComposerTrayTriggerClassName } from './session-composer-styles';
import { ComposerVerbDock, taskDispatchDraftKey } from './task-dispatch-composer';
import { describeImplicitProjectFailure, machineComposerProps, useMachineCreateContext } from './use-machine-create-target';
import { openGroupFolder, rememberGroupFolder, retryGroupFolderMemory, useGroupFolderMemory, takeGroupCreationFolder, type GroupFolderChoice } from './group-agent-folder';

const folderPrompts = ['groupAgent.explainFolder', 'groupAgent.fixTest', 'groupAgent.summarizeFile'] as const;
const generalPrompts = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'] as const;
const folderName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

type Folder = GroupFolderChoice & { path: string };
type Selection = { deviceId: string | null; folder: Folder | null };
const selectedMenuRow = 'aria-checked:bg-(--em-surface-base-hover)';

export function GroupAgentChatBody({ chatId, children }: { chatId: string; children: ReactNode }) {
  const verb = useComposerVerb(chatId);
  const request = useComposerVerbRequest(chatId);
  const creating = verb === 'task' && readComposerVerbChat(chatId)?.joinable === true;
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div className={`${creating ? 'hidden' : 'flex'} min-h-0 min-w-0 flex-1 flex-col`}>
        {children}
      </div>
      {creating ? <GroupAgentCreation key={`${chatId}:${request}`} chatId={chatId} /> : <ComposerVerbDock chatId={chatId} />}
    </div>
  );
}

const GroupAgentCreation = observer(function GroupAgentCreation({ chatId }: { chatId: string }) {
  const { translate } = useSessionMessages();
  const draftKey = taskDispatchDraftKey(chatId);
  const [selection, setSelection] = useState<Selection | undefined>(() => {
    const folder = takeGroupCreationFolder(chatId);
    return folder ? { deviceId: folder.deviceId, folder } : undefined;
  });
  const [folderSearch, setFolderSearch] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const [browseFailed, setBrowseFailed] = useState(false);
  const selecting = useRef(false);
  const dock = useRef<HTMLDivElement>(null);
  const { userId, memory } = useGroupFolderMemory(chatId);
  useEffect(() => remoteHostsStore.start(), []);
  useState(() => {
    const carried = takeComposerCarry(chatId);
    if (carried) composerDrafts.set(draftKey, carried);
  });

  const localDeviceId = accountProjectsStore.localDeviceId;
  const machines = remoteHostsStore.pickableMachineIds();
  const deviceIds = [localDeviceId, ...machines];
  const ownedIds = new Set(deviceIds);
  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined;
  const bindings = accountProjectsStore.project(chatId)?.bindings ?? [];
  const projectIds = bindings.flatMap((item) => ownedIds.has(item.deviceId) ? [item.localProjectId] : []);
  if (remembered?.projectId && ownedIds.has(remembered.deviceId)) projectIds.push(remembered.projectId);
  const rows = useProjectFolders(chatId, projectIds);
  const folders: Folder[] = rows.folders?.flatMap(({ deviceId, projectId, workspaceId, path, placeholder }) => {
    const device = deviceId ?? localDeviceId;
    return !placeholder && device && ownedIds.has(device) ? [{ deviceId: device, projectId, workspaceId, path }] : [];
  }) ?? [];
  const rememberedFolder = remembered?.workspaceId ? folders.find((folder) => (
    folder.workspaceId === remembered.workspaceId && folder.deviceId === remembered.deviceId && folder.projectId === remembered.projectId
  )) : undefined;
  const defaultFolder = remembered === undefined
    ? folders.find((folder) => bindings.some((binding) => binding.localProjectId === folder.projectId && binding.deviceId === folder.deviceId))
    : rememberedFolder;
  const defaultDevice = remembered?.deviceId ?? defaultFolder?.deviceId ?? localDeviceId;
  const deviceId = selection ? selection.deviceId : ownedIds.has(defaultDevice) ? defaultDevice : localDeviceId;
  const choice = selection ? selection.folder : defaultFolder;
  const waiting = !selection && (memory.state === 'unknown' ||
    (remembered !== null && (!localDeviceId || accountProjectsStore.status === 'loading' || (rows.folders === null && !rows.loadError))));
  const readFailed = !selection && (memory.state === 'error' || (memory.state === 'value' && Boolean(memory.error)));
  const missing = !selection && !waiting && !choice && Boolean(remembered?.projectId || rows.loadError || !ownedIds.has(defaultDevice));
  const remote = deviceId && deviceId !== localDeviceId ? deviceId : null;
  const target = choice?.projectId;
  useEnsureMounted(target ? [target] : []);
  const context = useMachineCreateContext(remote ? { deviceId: remote, projectId: target } : null);
  const home = useReplica(implicitSessionHome, !remote && !choice && !waiting && !readFailed && !missing ? [] : null);
  const homeFailure = home.state === 'error' ? describeImplicitProjectFailure(home.error, translate) : null;
  const host = context?.host ?? machineLibraryHost(null);
  const labelOf = (id: string | null) => !id || id === localDeviceId
    ? translate('task.deviceLocal')
    : remoteHostsStore.device(id)?.label ?? id;
  const selectedLabel = choice ? folderName(choice.path) : translate('groupAgent.noFolder');

  const browse = async (machine: string | null) => {
    if (selecting.current || !localDeviceId) return;
    selecting.current = true;
    setBrowsing(true);
    setBrowseFailed(false);
    try {
      if (machine && remoteHostsStore.connectionState(machine) === 'asleep' &&
        !await remoteHostsStore.wakeCloudComputer(machine)) throw new Error('Could not wake the selected computer');
      const path = machine
        ? await remoteHostsStore.pickFolder(machine, '~')
        : await rpc.app.openSelectDirectoryDialog({ title: translate('groupAgent.otherFolder'), message: translate('groupAgent.chooseFolder') });
      if (!path) return;
      const folder = await openGroupFolder(chatId, machine, path);
      const picked = { ...folder, deviceId: machine ?? localDeviceId };
      setSelection({ deviceId: picked.deviceId, folder: picked });
      rows.reload();
    } catch (error) {
      log.warn('[group-agent] folder selection failed', { error });
      setBrowseFailed(true);
    } finally {
      selecting.current = false;
      setBrowsing(false);
    }
  };
  const pickFolder = (folder: Folder | null) => {
    setSelection({ deviceId, folder });
    setBrowseFailed(false);
  };
  const pickDevice = (nextId: string | null) => {
    if (nextId === deviceId) return;
    setSelection({ deviceId: nextId, folder: defaultFolder?.deviceId === nextId ? defaultFolder : null });
    setBrowseFailed(false);
  };
  const search = folderSearch.trim().toLowerCase();
  const visibleFolders = folders
    .filter((folder) => folder.deviceId === deviceId && (!search || folder.path.toLowerCase().includes(search)))
    .sort((left, right) => Number(right === rememberedFolder) - Number(left === rememberedFolder));
  const canBrowse = remote ? ['connected', 'asleep'].includes(remoteHostsStore.connectionState(remote) ?? '') : Boolean(localDeviceId);

  return (
    <section data-testid="group-agent-creation" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center px-2 pt-1">
        <Button variant="ghost" size="sm" className="text-(--em-foreground-muted)" onClick={() => setComposerVerb(chatId, null)}>
          <ArrowLeft size={14} />{translate('groupAgent.back')}
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center px-4">
        <ComposerEmptyHero
          title={translate('groupAgent.title')}
          hint={translate('groupAgent.description')}
          starters={(choice ? folderPrompts : generalPrompts).map((key) => ({ label: translate(key), prompt: translate(key) }))}
          draftKey={draftKey}
          onStarter={() => { if (dock.current) focusSessionComposer(dock.current); }}
        />
      </div>
      <div className={sessionComposerDockBandClassName}>
        <div ref={dock} className={sessionComposerDockedWidthClassName} data-testid="group-agent-creation-composer">
          {readFailed ? <button type="button" className="mb-1 px-2 text-xs underline" onClick={() => void retryGroupFolderMemory()}>{translate('taskDispatch.projectMemoryFailed')}</button> : null}
          <ComposerTray
            projectPicker={null}
            devicePicker={
              <DropdownMenu.Root>
                <DropdownMenu.Trigger
                  className={`${sessionComposerTrayTriggerClassName} max-w-[45%]`}
                  data-testid="group-agent-device-trigger"
                  aria-label={translate('groupAgent.chooseDevice')}
                  disabled={browsing}
                >
                  <Monitor className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{labelOf(deviceId)}</span>
                  <ChevronDown className="size-3 shrink-0" aria-hidden />
                </DropdownMenu.Trigger>
                <DropdownMenu.Content side="top" align="start" className="w-60 max-w-[calc(100vw-2rem)]">
                  <div className="px-3 pb-1 pt-2 text-[length:var(--font-caption)] text-(--em-foreground-muted)">{translate('groupAgent.chooseDevice')}</div>
                  {deviceIds.map((id) => (
                    <MenuItem
                      key={id ?? 'local'}
                      className={selectedMenuRow}
                      icon={<Monitor size={14} />}
                      shortcut={id === localDeviceId ? translate('groupAgent.thisComputer') : undefined}
                      checked={id === deviceId}
                      onClick={() => pickDevice(id)}
                    >
                      {labelOf(id)}
                    </MenuItem>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            }
            folderPicker={
              <DropdownMenu.Root onOpenChange={(open) => { if (!open) setFolderSearch(''); }}>
                <DropdownMenu.Trigger
                  className={`${sessionComposerTrayTriggerClassName}${choice ? ' text-(--em-foreground)' : ''}`}
                  data-testid="group-agent-folder-trigger"
                  aria-label={translate('groupAgent.chooseFolder')}
                  title={choice?.path}
                  disabled={browsing}
                >
                  <Folder className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{selectedLabel}</span>
                  <ChevronDown className="size-3 shrink-0" aria-hidden />
                </DropdownMenu.Trigger>
                <DropdownMenu.Content side="top" align="start" className="w-[300px] max-w-[calc(100vw-2rem)]">
                  <MenuSearch
                    value={folderSearch}
                    onChange={setFolderSearch}
                    placeholder={remote
                      ? translate('groupAgent.searchDeviceFolders', { device: labelOf(deviceId) })
                      : translate('groupAgent.searchLocalFolders')}
                    empty={Boolean(search) && visibleFolders.length === 0}
                    noResults={translate('groupAgent.noFoldersMatch')}
                  />
                  {visibleFolders.map((folder) => (
                    <MenuItem
                      key={`${folder.projectId}:${folder.workspaceId}`}
                      className={selectedMenuRow}
                      icon={<Folder size={14} />}
                      title={folder.path}
                      checked={choice?.workspaceId === folder.workspaceId && choice.projectId === folder.projectId}
                      onClick={() => pickFolder(folder)}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 truncate">{folderName(folder.path)}</span>
                        {rememberedFolder === folder
                          ? <span className="ms-auto shrink-0 text-[length:var(--font-caption)] text-(--em-foreground-muted)">{translate('groupAgent.lastUsed')}</span> : null}
                      </span>
                    </MenuItem>
                  ))}
                  <MenuSeparator />
                  <MenuItem className={selectedMenuRow} icon={<X size={14} />} checked={!choice} onClick={() => pickFolder(null)}>{translate('groupAgent.noFolder')}</MenuItem>
                  <MenuItem icon={<Plus size={14} />} onClick={() => void browse(remote)} disabled={!canBrowse}>{translate('groupAgent.otherFolder')}</MenuItem>
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            }
            host={host}
          >
            <NewSessionComposer
              draftKey={draftKey}
              placeholder={translate('groupAgent.placeholder')}
              taskChatId={chatId}
              birthChatId={chatId}
              workspaceId={choice?.workspaceId ?? null}
              {...machineComposerProps(context, {
                projectId: target ?? (home.state === 'value' ? home.value : undefined),
                blockReason: browseFailed ? translate('groupAgent.folderFailed') : missing ? translate('groupAgent.folderMissing') : homeFailure,
                isContextPending: waiting || readFailed || browsing,
              })}
              onSessionCreated={() => {
                if (userId) {
                  const saved = choice ? { deviceId: choice.deviceId, projectId: choice.projectId, workspaceId: choice.workspaceId } : deviceId ? { deviceId } : null;
                  void rememberGroupFolder(userId, chatId, saved).catch((error: unknown) => {
                    log.warn('[group-agent] could not remember the folder', { error });
                    toast({ title: translate('task.newSessionMemoryNotSaved'), tier: 'warning' });
                  });
                }
                setComposerVerb(chatId, null);
              }}
            />
          </ComposerTray>
        </div>
      </div>
    </section>
  );
});
