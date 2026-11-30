import { useEffect, useRef, useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { ArrowLeft, ChevronDown, Folder, Monitor, Plus, X } from '@/lib/icons';
import { DropdownMenu, MenuItem, MenuSeparator } from '@/components/ui/Menu';
import { readComposerVerbChat, setComposerVerb, takeComposerCarry, useComposerVerb } from '@/lib/composerVerbBridge';
import { useReplica } from '@/lib/replica';
import { rpc } from '@renderer/lib/ipc';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { machineLibraryHost } from '@renderer/features/library/library-host';
import { useEnsureMounted } from '@renderer/features/projects/hooks/use-ensure-mounted';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';
import { useProjectFolders } from '@renderer/features/projects/components/main-panel/project-folders';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { toast } from '@renderer/lib/hooks/use-toast';
import { composerDrafts } from './composer-drafts';
import { ComposerTray } from './composer-tray';
import { implicitSessionHome } from './implicit-session-home-project';
import { NewSessionComposer } from './new-session-page';
import { sessionComposerDockedWidthClassName } from './session-composer-styles';
import { ComposerVerbDock, taskDispatchDraftKey } from './task-dispatch-composer';
import { describeImplicitProjectFailure, machineComposerProps, useMachineCreateContext } from './use-machine-create-target';
import { openGroupFolder, rememberGroupFolder, retryGroupFolderMemory, useGroupFolderMemory, type GroupFolderChoice } from './group-agent-folder';

const folderPrompts = ['groupAgent.explainFolder', 'groupAgent.fixTest', 'groupAgent.summarizeFile'] as const;
const generalPrompts = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'] as const;
const folderName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

type Folder = NonNullable<GroupFolderChoice> & { path: string };

export function GroupAgentChatBody({ chatId, children }: { chatId: string; children: ReactNode }) {
  const verb = useComposerVerb(chatId);
  const creating = verb === 'task' && readComposerVerbChat(chatId)?.joinable === true;
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div inert={creating} className={`flex min-h-0 min-w-0 flex-1 flex-col ${creating ? 'opacity-[.32]' : ''}`}>
        {children}
      </div>
      {creating ? <GroupAgentCreation key={chatId} chatId={chatId} /> : <ComposerVerbDock chatId={chatId} />}
    </div>
  );
}

const GroupAgentCreation = observer(function GroupAgentCreation({ chatId }: { chatId: string }) {
  const { translate } = useSessionMessages();
  const draftKey = taskDispatchDraftKey(chatId);
  const [picked, setPicked] = useState<Folder | null>();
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
  const ownedIds = new Set([localDeviceId, ...machines]);
  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined;
  const bindings = accountProjectsStore.project(chatId)?.bindings ?? [];
  const projectIds = bindings.flatMap((item) => ownedIds.has(item.deviceId) ? [item.localProjectId] : []);
  if (remembered && ownedIds.has(remembered.deviceId)) projectIds.push(remembered.projectId);
  const rows = useProjectFolders(chatId, projectIds);
  const folders: Folder[] = rows.folders?.flatMap(({ deviceId, projectId, workspaceId, path, placeholder }) => {
    const device = deviceId ?? localDeviceId;
    return !placeholder && device && ownedIds.has(device) ? [{ deviceId: device, projectId, workspaceId, path }] : [];
  }) ?? [];
  const defaultFolder = remembered === null ? null : remembered
    ? folders.find((folder) => folder.workspaceId === remembered.workspaceId && folder.deviceId === remembered.deviceId && folder.projectId === remembered.projectId)
    : folders.find((folder) => bindings.some((binding) => binding.localProjectId === folder.projectId && binding.deviceId === folder.deviceId));
  const choice = picked === undefined ? defaultFolder : picked;
  const waiting = picked === undefined && (memory.state === 'unknown' ||
    (remembered !== null && (!localDeviceId || accountProjectsStore.status === 'loading' || (rows.folders === null && !rows.loadError))));
  const readFailed = picked === undefined && (memory.state === 'error' || (memory.state === 'value' && Boolean(memory.error)));
  const missing = picked === undefined && !waiting && !choice && Boolean(remembered || rows.loadError);
  const remote = choice && choice.deviceId !== localDeviceId ? choice.deviceId : null;
  const target = choice ? choice.projectId : undefined;
  useEnsureMounted(target ? [target] : []);
  const context = useMachineCreateContext(remote ? { deviceId: remote, projectId: target } : null);
  const home = useReplica(implicitSessionHome, !choice && !waiting && !readFailed && !missing ? [] : null);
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
      setPicked({ deviceId: machine ?? localDeviceId, ...folder });
      rows.reload();
    } catch (error) {
      log.warn('[group-agent] folder selection failed', { error });
      setBrowseFailed(true);
    } finally {
      selecting.current = false;
      setBrowsing(false);
    }
  };
  const pick = (folder: Folder | null) => {
    setPicked(folder);
    setBrowseFailed(false);
  };

  const picker = (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md bg-(--em-surface-base-hover) px-2 text-xs hover:bg-(--em-surface-base-active)"
        data-testid="group-agent-folder-trigger"
        aria-label={translate('groupAgent.chooseFolder')}
        disabled={browsing}
      >
        <Monitor size={13} />
        <span>{labelOf(choice?.deviceId ?? null)}</span>
        <span aria-hidden="true">›</span>
        {choice ? <Folder size={13} /> : null}
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown size={12} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="top" align="start" className="w-[300px] max-w-[calc(100vw-2rem)]">
        {[localDeviceId, ...machines].filter((id): id is string => id !== null).map((id) => (
          <div key={id} role="group" aria-label={labelOf(id)}>
            <div className="px-3 pb-0.5 pt-2 text-xs text-(--em-foreground-muted)">{labelOf(id)}</div>
            {folders.filter((folder) => folder.deviceId === id).map((folder) => (
              <MenuItem
                key={folder.workspaceId}
                icon={<Folder size={14} />}
                title={folder.path}
                checked={choice?.workspaceId === folder.workspaceId && choice.deviceId === id}
                onClick={() => pick(folder)}
              >
                {folderName(folder.path)}
                {remembered?.workspaceId === folder.workspaceId && remembered.deviceId === id
                  ? <span className="ms-2 text-xs text-(--em-foreground-muted)">{translate('groupAgent.lastUsed')}</span> : null}
              </MenuItem>
            ))}
            {id === localDeviceId ? null : (
              <MenuItem
                icon={<Plus size={14} />}
                disabled={!['connected', 'asleep'].includes(remoteHostsStore.connectionState(id) ?? '')}
                onClick={() => void browse(id)}
              >{translate('groupAgent.otherFolder')}</MenuItem>
            )}
          </div>
        ))}
        <MenuSeparator />
        <MenuItem icon={<X size={14} />} checked={choice === null} onClick={() => pick(null)}>{translate('groupAgent.noFolder')}</MenuItem>
        <MenuItem icon={<Plus size={14} />} onClick={() => void browse(null)} disabled={!localDeviceId}>{translate('groupAgent.otherFolder')}</MenuItem>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );

  return (
    <section data-testid="group-agent-creation" className="pointer-events-none absolute inset-0 z-20 flex flex-col justify-end">
      <button
        type="button"
        className="pointer-events-auto absolute start-2 top-1 inline-flex h-6 items-center gap-1 rounded-md px-2 text-[13px] text-(--em-foreground-muted) hover:bg-(--em-surface-base-hover)"
        onClick={() => setComposerVerb(chatId, null)}
      ><ArrowLeft size={14} />{translate('groupAgent.back')}</button>
      <div className="bg-[linear-gradient(to_bottom,transparent,var(--em-surface-base)_34%)] px-4 pb-2 pt-[clamp(32px,11vh,96px)]">
        <div className={sessionComposerDockedWidthClassName}>
          <div className="mb-[clamp(12px,4.6vh,42px)] text-center">
            <span aria-hidden="true" className="mx-auto mb-[18px] block size-2.5 rounded-full bg-(--em-foreground) ring-[6px] ring-(--em-surface-base-hover)" />
            <h2 className="text-[22px] font-semibold leading-[30px]">{translate('groupAgent.title')}</h2>
            <p className="mt-1.5 text-sm leading-[22px] text-(--em-foreground-muted)">{translate('groupAgent.description')}</p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {(choice ? folderPrompts : generalPrompts).map((key) => (
                <button
                  key={key}
                  type="button"
                  className="pointer-events-auto h-7 rounded-full border border-(--em-border) bg-(--em-surface-base) px-3 text-[13px] font-medium hover:bg-(--em-surface-base-hover)"
                  onClick={() => {
                    composerDrafts.set(draftKey, translate(key));
                    if (dock.current) focusSessionComposer(dock.current);
                  }}
                >{translate(key)}</button>
              ))}
            </div>
          </div>
          <div ref={dock} className="pointer-events-auto [&_[data-slot=composer-bar]]:border-(--em-border-1)" data-testid="group-agent-creation-composer">
            {readFailed ? <button type="button" className="mb-1 px-2 text-xs underline" onClick={() => void retryGroupFolderMemory()}>{translate('taskDispatch.projectMemoryFailed')}</button> : null}
            <ComposerTray projectPicker={picker} devicePicker={null} host={host}>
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
                    const saved = choice ? { deviceId: choice.deviceId, projectId: choice.projectId, workspaceId: choice.workspaceId } : null;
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
      </div>
    </section>
  );
});
