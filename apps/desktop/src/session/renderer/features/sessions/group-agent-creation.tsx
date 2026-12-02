import { useEffect, useRef, useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { readComposerVerbChat, setComposerVerb, takeComposerCarry, useComposerVerb, useComposerVerbRequest } from '@/lib/composerVerbBridge';
import { useReplica } from '@/lib/replica';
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
import { implicitSessionHome } from './implicit-session-home-project';
import { ComposerEmptyHero, NewSessionComposer } from './new-session-page';
import { ComposerTray } from './composer-tray';
import { cancelComposerVerb, composerVerbLook, taskDispatchDraftKey } from './composer-verb-tag';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName } from './session-composer-styles';
import { ComposerDevicePicker, ComposerFolderPicker, composerDeviceIds, useComposerFolderBrowse, type ComposerFolder } from './composer-device-folder-pickers';
import { ComposerVerbDock } from './task-dispatch-composer';
import { describeImplicitProjectFailure, machineComposerProps, useMachineCreateContext } from './use-machine-create-target';
import { openGroupFolder, rememberGroupFolder, retryGroupFolderMemory, useGroupFolderMemory, takeGroupCreationFolder } from './group-agent-folder';

const folderPrompts = ['groupAgent.explainFolder', 'groupAgent.fixTest', 'groupAgent.summarizeFile'] as const;
const generalPrompts = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'] as const;

type Folder = ComposerFolder;
type Selection = { deviceId: string | null; folder: Folder | null };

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
  const dock = useRef<HTMLDivElement>(null);
  const { userId, memory } = useGroupFolderMemory(chatId);
  useEffect(() => remoteHostsStore.start(), []);
  useState(() => {
    const carried = takeComposerCarry(chatId);
    if (carried) composerDrafts.set(draftKey, carried);
  });

  const localDeviceId = accountProjectsStore.localDeviceId;
  const ownedIds = new Set(composerDeviceIds());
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

  const { browsing, failed: browseFailed, clearFailed, browse, canBrowse: canBrowseOn } = useComposerFolderBrowse(
    (machine, path) => openGroupFolder(chatId, machine, path),
    (picked) => {
      setSelection({ deviceId: picked.deviceId, folder: picked });
      rows.reload();
    },
  );
  const pickFolder = (folder: Folder | null) => {
    setSelection({ deviceId, folder });
    clearFailed();
  };
  const pickDevice = (nextId: string | null) => {
    setSelection({ deviceId: nextId, folder: defaultFolder?.deviceId === nextId ? defaultFolder : null });
    clearFailed();
  };
  const visibleFolders = folders.filter((folder) => folder.deviceId === deviceId);
  const canBrowse = canBrowseOn(remote);

  return (
    <section data-testid="group-agent-creation" className="flex min-h-0 min-w-0 flex-1 flex-col">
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
            devicePicker={<ComposerDevicePicker deviceId={deviceId} onPick={pickDevice} disabled={browsing} />}
            folderPicker={
              <ComposerFolderPicker
                deviceId={deviceId}
                folders={visibleFolders}
                choice={choice}
                lastUsed={rememberedFolder}
                onPick={pickFolder}
                onBrowse={() => void browse(remote)}
                canBrowse={canBrowse}
                disabled={browsing}
              />
            }
            host={host}
          >
            <NewSessionComposer
              draftKey={draftKey}
              placeholder={translate('groupAgent.placeholder')}
              verb={composerVerbLook('task', { label: translate('taskDispatch.agent'), onCancel: () => cancelComposerVerb(chatId, draftKey), testId: 'task-dispatch' })}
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
