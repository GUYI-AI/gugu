import { useEffect, useRef, useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { useReplica, valueOf } from '@/lib/replica';
import { myMounts, mountsOf } from '@/lib/groups/groupMounts';
import { useThisDeviceId } from '@/store/thisDevice';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { machineLibraryHost } from '@renderer/features/library/library-host';
import { useEnsureMounted } from '@renderer/features/projects/hooks/use-ensure-mounted';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { toast } from '@renderer/lib/hooks/use-toast';
import { implicitSessionHome } from './implicit-session-home-project';
import { ComposerEmptyHero, NewSessionComposer } from './new-session-composer';
import { ComposerTray } from './composer-tray';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName } from './session-composer-styles';
import { ComposerDevicePicker, ComposerFolderPicker, composerDeviceIds, useComposerFolderBrowse, type ComposerFolder, type ComposerFolderPlace } from './composer-device-folder-pickers';
import { describeImplicitProjectFailure, machineComposerProps, useMachineCreateContext } from './use-machine-create-target';
import { openFolderProject } from './open-folder-project';
import { rememberGroupFolder, retryGroupFolderMemory, useGroupFolderMemory } from './group-agent-folder';

const folderPrompts = ['groupAgent.explainFolder', 'groupAgent.fixTest', 'groupAgent.summarizeFile'] as const;
const generalPrompts = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'] as const;

type Selection = { deviceId: string | null; folder: ComposerFolder | null };
type ComposerExtras = Omit<Parameters<typeof NewSessionComposer>[0], 'draftKey' | 'workspaceId' | 'onSessionCreated' | 'projectId'>;
type Created = { projectId: string; sessionId: string };

const openFolder = async (machine: string | null, path: string) => (await openFolderProject(machine, path)).folder;

/**
 * Where a new agent works: a computer, then a folder on it (11-30 design「选文件夹：电脑和文件夹是两个选择」). One rule for
 * every place an agent is created (the group's Create Agent page, the New Agent page, a chat's 派任务 box):
 * - Computers: every device on the account (composerDeviceIds), offline ones included and marked.
 * - Default folder: the one remembered for `memoryKey`, else my first mount in `chatId`'s group on the chosen computer,
 *   else none (that computer's task workspace). The folders offered: the remembered one, then my mounts in that group.
 * - 「选其他文件夹…」 picks any folder on the chosen computer; it mounts nothing.
 * A folder is a path; it becomes the engine's workspace on that computer (openFolderProject) when it is chosen.
 */
function useAgentFolderChoice({ memoryKey, chatId, initial }: { memoryKey: string; chatId: string | null; initial?: Selection }) {
  const { translate } = useSessionMessages();
  const [selection, setSelection] = useState<Selection | undefined>(initial);
  const { userId, memory } = useGroupFolderMemory(memoryKey);
  const localDeviceId = useThisDeviceId();
  const mountsReading = useReplica(myMounts, chatId ? [] : null);
  useEffect(() => remoteHostsStore.start(), []);

  const ownedIds = new Set(composerDeviceIds(localDeviceId));
  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined;
  const mounts = chatId ? mountsOf(valueOf(mountsReading) ?? [], chatId) : [];
  const defaultDevice = remembered?.deviceId ?? localDeviceId;
  const deviceId = selection ? selection.deviceId : defaultDevice && ownedIds.has(defaultDevice) ? defaultDevice : localDeviceId;
  const rememberedPath = remembered?.deviceId === deviceId ? remembered.path : undefined;
  const places: ComposerFolderPlace[] = deviceId ? [
    ...(rememberedPath ? [{ deviceId, path: rememberedPath }] : []),
    ...mounts.filter((mount) => mount.deviceId === deviceId && mount.path !== rememberedPath).map(({ path }) => ({ deviceId, path })),
  ] : [];
  const waiting = !selection && (memory.state === 'unknown' || !localDeviceId || (chatId !== null && mountsReading.state === 'unknown'));
  const readFailed = !selection && (memory.state === 'error' || (memory.state === 'value' && Boolean(memory.error)));
  const missing = !selection && !waiting && Boolean(remembered && !ownedIds.has(remembered.deviceId));
  // The default folder: the remembered one (a computer remembered with no folder = none), else my first mount here.
  const defaultPlace = remembered === null || (remembered && !rememberedPath) ? undefined : places[0];

  const browse = useComposerFolderBrowse(openFolder, (picked) => setSelection({ deviceId: picked.deviceId, folder: picked }));
  // The default is opened as a click on it would be (once): until then the box waits.
  const defaultKey = !selection && !waiting && !readFailed && !missing && defaultPlace ? `${defaultPlace.deviceId}\u0000${defaultPlace.path}` : null;
  useEffect(() => { if (defaultPlace && defaultKey) void browse.pick(defaultPlace); }, [defaultKey]);
  const choice = selection ? selection.folder : null;
  const remote = deviceId && deviceId !== localDeviceId ? deviceId : null;
  const target = choice?.projectId;
  useEnsureMounted(target ? [target] : []);
  const context = useMachineCreateContext(remote ? { deviceId: remote, projectId: target } : null);
  const pending = waiting || readFailed || browse.browsing || (defaultKey !== null && !browse.failed);
  const home = useReplica(implicitSessionHome, !remote && !choice && !pending && !missing ? [] : null);
  const homeFailure = home.state === 'error' ? describeImplicitProjectFailure(home.error, translate) : null;

  const pickFolder = (folder: ComposerFolderPlace | null) => {
    if (folder) void browse.pick(folder);
    else {
      setSelection({ deviceId, folder: null });
      browse.clearFailed();
    }
  };
  const pickDevice = (nextId: string | null) => {
    setSelection({ deviceId: nextId, folder: null });
    browse.clearFailed();
  };
  return {
    choice,
    remote,
    host: context?.host ?? machineLibraryHost(null),
    readFailed,
    devicePicker: <ComposerDevicePicker deviceId={deviceId} onPick={pickDevice} disabled={browse.browsing} />,
    folderPicker: (lastUsedLabel?: string) => (
      <ComposerFolderPicker
        deviceId={deviceId}
        folders={places}
        choice={choice}
        lastUsed={rememberedPath}
        lastUsedLabel={lastUsedLabel}
        onPick={pickFolder}
        onBrowse={() => void browse.browse(remote)}
        canBrowse={browse.canBrowse(remote)}
        disabled={browse.browsing}
      />
    ),
    composerProps: {
      workspaceId: choice?.workspaceId ?? null,
      ...machineComposerProps(context, {
        projectId: target ?? (home.state === 'value' ? home.value : undefined),
        blockReason: browse.failed ? translate('groupAgent.folderFailed') : missing ? translate('groupAgent.folderMissing') : homeFailure,
        isContextPending: pending,
      }),
    },
    remember: () => {
      if (!userId) return;
      const saved = choice ? { deviceId: choice.deviceId, path: choice.path } : deviceId ? { deviceId } : null;
      void rememberGroupFolder(userId, memoryKey, saved).catch((error: unknown) => {
        log.warn('[agent-creation] could not remember the folder', { error });
        toast({ title: translate('session.newSessionMemoryNotSaved'), tier: 'warning' });
      });
    },
  };
}

function MemoryReadFailed({ shown }: { shown: boolean }) {
  const { translate } = useSessionMessages();
  return shown ? <button type="button" className="mb-1 px-2 text-xs underline" onClick={() => void retryGroupFolderMemory()}>{translate('sessionDispatch.projectMemoryFailed')}</button> : null;
}

/**
 * Creating an Agent: the empty-state hero, then the computer and folder pickers above the composer. The group's Create
 * Agent page and the sidebar's New Agent page render this one block; a page says only what is its own: the words, where
 * the last choice is remembered, and the group whose mounts it offers.
 */
export const AgentCreationBlock = observer(function AgentCreationBlock({
  memoryKey,
  chatId = null,
  draftKey,
  title,
  hint,
  lastUsedLabel,
  initial,
  onCreated,
  composer,
  testId,
}: {
  /** Where the last device and folder are remembered (group: its chat id). */
  memoryKey: string;
  /** The group whose mounts are offered and lead the default; none = only the remembered folder. */
  chatId?: string | null;
  draftKey: string;
  title: string;
  hint: string;
  lastUsedLabel: string;
  /** A computer asked for before the block opened. */
  initial?: Selection;
  onCreated?: (result: Created) => void;
  composer?: ComposerExtras;
  testId: string;
}) {
  const { translate } = useSessionMessages();
  const dock = useRef<HTMLDivElement>(null);
  const place = useAgentFolderChoice({ memoryKey, chatId, initial });
  return (
    <section data-testid={testId} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 items-center justify-center px-4">
        <ComposerEmptyHero
          title={title}
          hint={hint}
          starters={(place.choice ? folderPrompts : generalPrompts).map((key) => ({ label: translate(key), prompt: translate(key) }))}
          draftKey={draftKey}
          onStarter={() => { if (dock.current) focusSessionComposer(dock.current); }}
        />
      </div>
      <div className={sessionComposerDockBandClassName}>
        <div ref={dock} className={sessionComposerDockedWidthClassName} data-testid={`${testId}-composer`}>
          <MemoryReadFailed shown={place.readFailed} />
          <ComposerTray bare projectPicker={null} devicePicker={place.devicePicker} folderPicker={place.folderPicker(lastUsedLabel)} host={place.host}>
            <NewSessionComposer
              // A different computer is a different create target: its agents and models, not the last one's.
              key={place.remote ?? 'local'}
              {...composer}
              draftKey={draftKey}
              {...place.composerProps}
              onSessionCreated={(result) => {
                place.remember();
                onCreated?.(result);
              }}
            />
          </ComposerTray>
        </div>
      </div>
    </section>
  );
});

/**
 * A chat's 派任务 box (SessionDispatchComposer): the same computer and folder choice as AgentCreationBlock, docked under
 * the chat, remembered per chat; `trailing` (the group chip) follows the folder picker.
 */
export const AgentDispatchTray = observer(function AgentDispatchTray({ chatId, groupId, draftKey, trailing, composer, onCreated }: {
  chatId: string;
  /** The group this chat is (or is a topic of): its mounts are offered. null = not in a group. */
  groupId: string | null;
  draftKey: string;
  trailing: ReactNode;
  composer: ComposerExtras;
  onCreated: (result: Created) => void;
}) {
  const place = useAgentFolderChoice({ memoryKey: chatId, chatId: groupId });
  return (
    <>
      <MemoryReadFailed shown={place.readFailed} />
      <ComposerTray projectPicker={null} devicePicker={place.devicePicker} folderPicker={<>{place.folderPicker()}{trailing}</>} host={place.host}>
        <NewSessionComposer
          key={place.remote ?? 'local'}
          {...composer}
          draftKey={draftKey}
          {...place.composerProps}
          onSessionCreated={(result) => {
            place.remember();
            onCreated(result);
          }}
        />
      </ComposerTray>
    </>
  );
});
