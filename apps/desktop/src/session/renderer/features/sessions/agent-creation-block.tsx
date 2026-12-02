import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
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
import { implicitSessionHome } from './implicit-session-home-project';
import { ComposerEmptyHero, NewSessionComposer } from './new-session-composer';
import { ComposerTray } from './composer-tray';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName } from './session-composer-styles';
import { ComposerDevicePicker, ComposerFolderPicker, composerDeviceIds, useComposerFolderBrowse, type ComposerFolder } from './composer-device-folder-pickers';
import { describeImplicitProjectFailure, machineComposerProps, useMachineCreateContext } from './use-machine-create-target';
import { rememberGroupFolder, retryGroupFolderMemory, useGroupFolderMemory } from './group-agent-folder';

const folderPrompts = ['groupAgent.explainFolder', 'groupAgent.fixTest', 'groupAgent.summarizeFile'] as const;
const generalPrompts = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'] as const;

type Selection = { deviceId: string | null; folder: ComposerFolder | null };
type ComposerExtras = Omit<Parameters<typeof NewSessionComposer>[0], 'draftKey' | 'workspaceId' | 'onSessionCreated' | 'projectId'>;

type CreationTargetOptions = {
  /** Where the last device and folder are remembered (group: its chat id). */
  memoryKey: string;
  /** Folders this place is bound to (a group's project on each device): they lead the list and the default. */
  bound?: readonly { deviceId: string; localProjectId: string }[];
  /** A choice made before the block opened (a folder picked in the group's header, a device asked for elsewhere). */
  initial?: Selection;
  openFolder: (machine: string | null, path: string) => Promise<Omit<ComposerFolder, 'deviceId'>>;
  lastUsedLabel: string;
};

/**
 * The computer and folder an agent starts in, and the two pickers that choose them (rules in AgentCreationBlock's doc).
 * Every page that creates an agent reads this one: AgentCreationBlock, and the project page whose folder card sits above
 * its composer (`pick` = a folder chosen on that card).
 */
export function useAgentCreationTarget({ memoryKey, bound = [], initial, openFolder, lastUsedLabel }: CreationTargetOptions) {
  const { translate } = useSessionMessages();
  const [selection, setSelection] = useState<Selection | undefined>(initial);
  const { userId, memory } = useGroupFolderMemory(memoryKey);
  useEffect(() => remoteHostsStore.start(), []);

  const localDeviceId = accountProjectsStore.localDeviceId;
  const ownedIds = new Set(composerDeviceIds());
  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined;
  const isBound = (folder: ComposerFolder) => bound.some((binding) => binding.localProjectId === folder.projectId && binding.deviceId === folder.deviceId);
  const projectIds = accountProjectsStore.projects.filter((project) => !project.archived)
    .flatMap((project) => project.bindings.flatMap((binding) => ownedIds.has(binding.deviceId) ? [binding.localProjectId] : []));
  for (const binding of bound) if (ownedIds.has(binding.deviceId)) projectIds.push(binding.localProjectId);
  if (remembered?.projectId && ownedIds.has(remembered.deviceId)) projectIds.push(remembered.projectId);
  const rows = useProjectFolders(memoryKey, projectIds);
  const folders: ComposerFolder[] = rows.folders?.flatMap(({ deviceId, projectId, workspaceId, path, placeholder }) => {
    const device = deviceId ?? localDeviceId;
    return !placeholder && device && ownedIds.has(device) ? [{ deviceId: device, projectId, workspaceId, path }] : [];
  }) ?? [];
  const rememberedFolder = remembered?.workspaceId ? folders.find((folder) => (
    folder.workspaceId === remembered.workspaceId && folder.deviceId === remembered.deviceId && folder.projectId === remembered.projectId
  )) : undefined;
  const defaultFolder = remembered === undefined ? folders.find(isBound) : rememberedFolder;
  const defaultDevice = remembered?.deviceId ?? defaultFolder?.deviceId ?? localDeviceId;
  const deviceId = selection ? selection.deviceId : defaultDevice && ownedIds.has(defaultDevice) ? defaultDevice : localDeviceId;
  const choice = selection ? selection.folder : defaultFolder;
  const waiting = !selection && (memory.state === 'unknown' ||
    (remembered !== null && (!localDeviceId || accountProjectsStore.status === 'loading' || (rows.folders === null && !rows.loadError))));
  const readFailed = !selection && (memory.state === 'error' || (memory.state === 'value' && Boolean(memory.error)));
  const missing = !selection && !waiting && !choice && Boolean(remembered?.projectId || rows.loadError || (defaultDevice && !ownedIds.has(defaultDevice)));
  const remote = deviceId && deviceId !== localDeviceId ? deviceId : null;
  const target = choice?.projectId;
  useEnsureMounted(target ? [target] : []);
  const context = useMachineCreateContext(remote ? { deviceId: remote, projectId: target } : null);
  const home = useReplica(implicitSessionHome, !remote && !choice && !waiting && !readFailed && !missing ? [] : null);
  const homeFailure = home.state === 'error' ? describeImplicitProjectFailure(home.error, translate) : null;

  const { browsing, failed: browseFailed, clearFailed, browse, pick, canBrowse } = useComposerFolderBrowse(openFolder, (picked) => {
    setSelection({ deviceId: picked.deviceId, folder: picked });
    rows.reload();
  });
  const pickFolder = (folder: ComposerFolder | null) => {
    if (folder) void pick(folder);
    else {
      setSelection({ deviceId, folder: null });
      clearFailed();
    }
  };
  const pickDevice = (nextId: string | null) => {
    setSelection({ deviceId: nextId, folder: defaultFolder?.deviceId === nextId ? defaultFolder : null });
    clearFailed();
  };
  const rank = (folder: ComposerFolder) => folder === rememberedFolder ? 0 : isBound(folder) ? 1 : 2;
  const visibleFolders = folders.filter((folder) => folder.deviceId === deviceId).sort((left, right) => rank(left) - rank(right));

  return {
    choice,
    remote,
    readFailed,
    /** A folder picked outside the tray (the project page's folder card): the same choice the tray shows. */
    pick: (folder: ComposerFolder) => pickFolder(folder),
    host: context?.host ?? machineLibraryHost(null),
    devicePicker: <ComposerDevicePicker deviceId={deviceId} onPick={pickDevice} disabled={browsing} />,
    folderPicker: (
      <ComposerFolderPicker
        deviceId={deviceId}
        folders={visibleFolders}
        choice={choice}
        lastUsed={rememberedFolder}
        lastUsedLabel={lastUsedLabel}
        onPick={pickFolder}
        onBrowse={() => void browse(remote)}
        canBrowse={canBrowse(remote)}
        disabled={browsing}
      />
    ),
    /** What the composer under the tray needs to start the agent where the tray says. */
    composer: {
      workspaceId: choice?.workspaceId ?? null,
      ...machineComposerProps(context, {
        projectId: target ?? (home.state === 'value' ? home.value : undefined),
        blockReason: browseFailed ? translate('groupAgent.folderFailed') : missing ? translate('groupAgent.folderMissing') : homeFailure,
        isContextPending: waiting || readFailed || browsing,
      }),
    },
    /** After the agent is created: this computer and folder are the next default here. */
    remember: () => {
      if (!userId) return;
      const saved = choice ? { deviceId: choice.deviceId, projectId: choice.projectId, workspaceId: choice.workspaceId } : deviceId ? { deviceId } : null;
      void rememberGroupFolder(userId, memoryKey, saved).catch((error: unknown) => {
        log.warn('[agent-creation] could not remember the folder', { error });
        toast({ title: translate('session.newSessionMemoryNotSaved'), tier: 'warning' });
      });
    },
  };
}

export type AgentCreationTarget = ReturnType<typeof useAgentCreationTarget>;

/** The computer and folder pickers in the composer's bare tray, over the composer itself. */
export function AgentCreationComposer({ target, draftKey, composer, onCreated, pending = false }: {
  target: AgentCreationTarget;
  draftKey: string;
  composer?: ComposerExtras;
  onCreated?: (result: { projectId: string; sessionId: string }) => void;
  /** Something this page still waits for (its group being made) holds the send, as a pending context does. */
  pending?: boolean;
}) {
  const { translate } = useSessionMessages();
  return (
    <>
      {target.readFailed ? <button type="button" className="mb-1 px-2 text-xs underline" onClick={() => void retryGroupFolderMemory()}>{translate('sessionDispatch.projectMemoryFailed')}</button> : null}
      <ComposerTray bare projectPicker={null} devicePicker={target.devicePicker} folderPicker={target.folderPicker} host={target.host}>
        <NewSessionComposer
          // A different computer is a different create target: its agents and models, not the last one's.
          key={target.remote ?? 'local'}
          {...composer}
          draftKey={draftKey}
          {...target.composer}
          isContextPending={pending || target.composer.isContextPending}
          onSessionCreated={(result) => {
            target.remember();
            onCreated?.(result);
          }}
        />
      </ComposerTray>
    </>
  );
}

/**
 * Creating an Agent: the empty-state hero, then the computer and folder pickers above the composer (11-30 design
 * 「选文件夹：电脑和文件夹是两个选择」). The group's Create Agent page and the sidebar's New Agent page render this one
 * block; a page says only what is its own: the words, where the last choice is remembered, the folders it binds, and
 * what a picked path becomes.
 *
 * - Computers: every device on the account (composerDeviceIds), offline ones included and marked.
 * - Folders: the account's folders on the chosen computer. The remembered one comes first (marked), then the ones
 *   `bound` to this place, then the rest.
 * - No folder = that computer's task workspace, and the starters turn to ones that need no file.
 */
export const AgentCreationBlock = observer(function AgentCreationBlock({
  memoryKey,
  draftKey,
  title,
  hint,
  lastUsedLabel,
  bound,
  initial,
  openFolder,
  onCreated,
  composer,
  testId,
}: CreationTargetOptions & {
  draftKey: string;
  title: string;
  hint: string;
  onCreated?: (result: { projectId: string; sessionId: string }) => void;
  composer?: ComposerExtras;
  testId: string;
}) {
  const { translate } = useSessionMessages();
  const target = useAgentCreationTarget({ memoryKey, bound, initial, openFolder, lastUsedLabel });
  const dock = useRef<HTMLDivElement>(null);
  return (
    <section data-testid={testId} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 items-center justify-center px-4">
        <ComposerEmptyHero
          title={title}
          hint={hint}
          starters={(target.choice ? folderPrompts : generalPrompts).map((key) => ({ label: translate(key), prompt: translate(key) }))}
          draftKey={draftKey}
          onStarter={() => { if (dock.current) focusSessionComposer(dock.current); }}
        />
      </div>
      <div className={sessionComposerDockBandClassName}>
        <div ref={dock} className={sessionComposerDockedWidthClassName} data-testid={`${testId}-composer`}>
          <AgentCreationComposer target={target} draftKey={draftKey} composer={composer} onCreated={onCreated} />
        </div>
      </div>
    </section>
  );
});
