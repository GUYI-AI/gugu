import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { observer } from 'mobx-react-lite';
import { queryClient, refreshFailure, useReplica, valueOf } from '@/lib/replica';
import { mountFolder, myMounts, mountsOf } from '@/lib/groups/groupMounts';
import { useThisDeviceId } from '@/store/thisDevice';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { machineLibraryHost } from '@renderer/features/library/library-host';
import { useEnsureMounted } from '@renderer/features/projects/hooks/use-ensure-mounted';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { toast } from '@renderer/lib/hooks/use-toast';
import { ComposerEmptyHero, NewSessionComposer } from './new-session-composer';
import { ComposerTray } from './composer-tray';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName } from './session-composer-styles';
import { ComposerDevicePicker, ComposerFolderPicker, composerDeviceIds, useComposerFolderBrowse, type ComposerFolder, type ComposerFolderPlace } from './composer-device-folder-pickers';
import { machineComposerProps, useMachineCreateContext } from './use-machine-create-target';
import { defaultGroupMount, sameFolder } from './agent-folder-default';
import { openFolderProject } from './open-folder-project';
import { rememberGroupFolder, retryGroupFolderMemory, useGroupFolderMemory } from './group-agent-folder';
import { getRendererSession } from '@/lib/sessionPublication';
import type { Expert } from '@/lib/experts';
import { openAppsLocation } from '@renderer/features/apps/apps-location';
import { openChatOnScreen } from '@renderer/features/chats/open-chat';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import type { ExpertCreation } from './create-session-modal/use-create-session-callback';
import { ComposerExpertPicker, useExpertCatalog } from './composer-expert-picker';
import { expertChoices } from './expert-choice';
import { handTeamToNewGroup } from './expert-team-handoff';

const folderPrompts = ['groupAgent.explainFolder', 'groupAgent.fixTest', 'groupAgent.summarizeFile'] as const;
const generalPrompts = ['groupAgent.research', 'groupAgent.releaseNotes', 'groupAgent.brainstormNames'] as const;

type Selection = { deviceId: string | null; folder: ComposerFolder | null };
type ComposerExtras = Omit<Parameters<typeof NewSessionComposer>[0], 'draftKey' | 'workspaceId' | 'onSessionCreated' | 'projectId'>;
type Created = { projectId: string; sessionId: string };

const openFolder = async (machine: string | null, path: string) => (await openFolderProject(machine, path)).folder;

/**
 * Every Agent is born with a folder (owner 12-04): there is no 「不用文件夹」. In a group (`required`) it is one of the
 * group's mounts; outside one it defaults to the folder last used, else the computer's first mounted folder. With none,
 * nothing is asked until send is pressed (design review 12-05, the New Agent page and a group's Create Agent page
 * alike): then the folder menu when a folder here can be used, else the folder dialog (askFolder).
 */
function useAgentFolderChoice({ memoryKey, chatId, required = false, initial }: { memoryKey: string; chatId: string | null; required?: boolean; initial?: Selection }) {
  const { translate, locale } = useSessionMessages();
  const [selection, setSelection] = useState<Selection | undefined>(initial);
  const { userId, memory } = useGroupFolderMemory(memoryKey, required);
  const localDeviceId = useThisDeviceId();
  const mountsReading = useReplica(myMounts, []);
  useEffect(() => remoteHostsStore.start(), []);

  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined;
  const mounts = chatId ? mountsOf(valueOf(mountsReading) ?? [], chatId) : [];
  const ownedIds = composerDeviceIds(localDeviceId, locale);
  const rememberedDevice = remembered?.deviceId;
  const preferredDevice = rememberedDevice && ownedIds.includes(rememberedDevice) ? rememberedDevice : localDeviceId;
  const legacyDevice = selection ? selection.deviceId : preferredDevice;
  // Outside a group: the folder last used, then the computer's mounted folders (any chat's), oldest first, each once.
  const deviceMounts = [...(valueOf(mountsReading) ?? [])].filter((mount) => mount.deviceId === legacyDevice)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const places: ComposerFolderPlace[] = required ? mounts : [
    ...(remembered?.path && remembered.deviceId === legacyDevice ? [{ deviceId: legacyDevice, path: remembered.path }] : []),
    ...deviceMounts,
  ].filter((place, index, all) => all.findIndex((other) => sameFolder(other, place)) === index);
  const [unavailable, setUnavailable] = useState<ComposerFolderPlace[]>([]);
  const available = (mount: ComposerFolderPlace) => mount.deviceId === localDeviceId ||
    (ownedIds.includes(mount.deviceId) && remoteHostsStore.device(mount.deviceId)?.isOnline === true);
  const defaultPlace = required
    ? defaultGroupMount(places, remembered, (mount) => available(mount) && !unavailable.some((failed) => sameFolder(failed, mount)))
    : places[0];
  const waitingForDevices = required && mounts.some((mount) => mount.deviceId !== localDeviceId) && !remoteHostsStore.hasReadDevices;
  const waiting = !selection && (memory.state === 'unknown' || !localDeviceId || mountsReading.state === 'unknown' || waitingForDevices);
  const readFailed = !selection && Boolean(refreshFailure(memory) || refreshFailure(mountsReading));
  const missing = !required && !selection && Boolean(remembered && !ownedIds.includes(remembered.deviceId));
  const deviceId = selection ? selection.deviceId : required ? defaultPlace?.deviceId ?? localDeviceId : preferredDevice;
  const remote = deviceId && deviceId !== localDeviceId ? deviceId : null;
  const [mountFailed, setMountFailed] = useState(false);
  const browse = useComposerFolderBrowse(openFolder, async (picked) => {
    setMountFailed(false);
    // In a group the agent works only in the group's folders (owner 12-04): another folder becomes one before it is chosen.
    if (required && chatId && !mounts.some((mount) => sameFolder(mount, picked))) {
      try {
        await mountFolder({ chatId, deviceId: picked.deviceId, path: picked.path });
      } catch (error) {
        setMountFailed(true);
        throw error;
      }
    }
    setSelection({ deviceId: picked.deviceId, folder: picked });
  });
  const path = !selection && !waiting && !readFailed && !missing ? defaultPlace?.path : undefined;
  const connecting = Boolean(required && path && remote && remoteHostsStore.connectionState(remote) === 'connecting');
  // Opening can create the workspace. Execute that command once for the chosen host/path.
  const opening = useMutation({
    mutationFn: async (place: ComposerFolderPlace & { machine: string | null }) => ({
      ...await openFolder(place.machine, place.path), deviceId: place.deviceId, path: place.path,
    }),
    onError: (error, place) => {
      log.warn('[agent-creation] could not open the default folder', { error });
      if (required) setUnavailable(previous => [...previous, place]);
    },
  }, queryClient);
  const openDefault = opening.mutate;
  useEffect(() => {
    if (deviceId && path && !connecting) openDefault({ deviceId, path, machine: remote });
  }, [deviceId, path, remote, connecting, openDefault]);
  const opened = opening.data;
  const defaultFailed = opening.isError && sameFolder(opening.variables, defaultPlace);
  const choice = selection ? selection.folder : path && sameFolder(opened, defaultPlace) ? opened : null;
  const target = choice?.projectId;
  useEnsureMounted(target ? [target] : []);
  const context = useMachineCreateContext(remote ? { deviceId: remote, projectId: target } : null);
  // No folder yet is not pending: the person may write and press send, and is asked then (askFolder).
  const pending = Boolean(waiting || readFailed || browse.browsing || (path && !choice && !defaultFailed));
  // A send with no folder asks for one: the folder menu when a folder it offers can be used now, else the folder dialog.
  // It answers whether one was chosen; the send waits for it (NewSessionComposer), and a cancel leaves the words as they are.
  const [menuOpen, setMenuOpen] = useState(false);
  const asking = useRef<((chosen: boolean) => void) | null>(null);
  const answer = (chosen: Promise<boolean> | boolean) => {
    const reply = asking.current;
    asking.current = null;
    void Promise.resolve(chosen).then((value) => reply?.(value));
  };
  const askFolder = () => new Promise<boolean>((resolve) => {
    asking.current = resolve;
    if (places.some(available)) setMenuOpen(true);
    else answer(browse.browse(remote));
  });

  const pickFolder = (folder: ComposerFolderPlace) => { answer(browse.pick(folder)); };
  const pickDevice = (nextId: string | null) => {
    setSelection({ deviceId: nextId, folder: null });
    browse.clearFailed();
    setMountFailed(false);
  };
  return {
    choice,
    remote,
    host: context?.host ?? machineLibraryHost(null),
    readFailed,
    retryReads: () => { void retryGroupFolderMemory(required ? memoryKey : undefined); void myMounts.refresh(); },
    // In a group the folder menu says the computer too: no computer picker beside it (owner 12-03).
    devicePicker: required ? null : <ComposerDevicePicker deviceId={deviceId} onPick={pickDevice} disabled={browse.browsing} />,
    folderPicker: (lastUsedLabel?: string) => (
      <ComposerFolderPicker
        deviceId={deviceId}
        folders={places}
        choice={choice}
        lastUsed={remembered?.path ? { deviceId: remembered.deviceId, path: remembered.path } : undefined}
        required={required}
        available={available}
        lastUsedLabel={lastUsedLabel}
        onPick={pickFolder}
        onBrowse={(machine) => answer(browse.browse(machine))}
        open={menuOpen}
        onOpenChange={(open) => { setMenuOpen(open); if (!open) answer(false); }}
        canBrowse={browse.canBrowse}
        disabled={browse.browsing}
      />
    ),
    composerProps: {
      workspaceId: choice?.workspaceId ?? null,
      ...(required && choice && { birthFolder: { deviceId: choice.deviceId, path: choice.path } }),
      ...machineComposerProps(context, {
        projectId: target,
        blockReason: mountFailed ? translate('groupAgent.folderMountFailed') : browse.failed || defaultFailed ? translate('groupAgent.folderFailed')
          : missing ? translate('groupAgent.folderMissing') : null,
        isContextPending: pending,
      }),
      ...(!choice && !pending && { askFolder }),
    },
    remember: () => {
      if (required || !userId) return;
      if (!choice) return;
      const saved = { deviceId: choice.deviceId, path: choice.path };
      void rememberGroupFolder(userId, memoryKey, saved).catch((error: unknown) => {
        log.warn('[agent-creation] could not remember the folder', { error });
        toast({ title: translate('session.newSessionMemoryNotSaved'), tier: 'warning' });
      });
    },
  };
}

/**
 * The expert or team a new agent is created carrying (dev management msg:2fdb9cd1): the chip after the folder picker,
 * kept with the draft (`expertChoices`). A team in a group is its lead plus members, created by this composer; a team
 * picked on a private page is handed to a new group named after it (`handTeamToNewGroup`), whose box creates them.
 */
function useAgentExpert(draftKey: string, chatId: string | null, folder: { deviceId: string; path: string } | null | undefined) {
  const { translate } = useSessionMessages();
  const { navigate } = useNavigate();
  const catalog = useExpertCatalog();
  // The pick as the catalog has it now: in the UI language of this moment, not the one it was picked in.
  const picked = expertChoices.get(draftKey);
  const expert = picked ? catalog?.byId[picked.id] ?? picked : null;
  const [handing, setHanding] = useState(false);
  const lead = expert?.teamLeadId ? catalog?.byId[expert.teamLeadId] ?? null : null;
  const creation: ExpertCreation | null = expert && catalog ? {
    expert,
    lead,
    members: expert.teamMemberIds.flatMap((id) => catalog.byId[id] ?? []),
    memberFirstTurn: (member: Expert) => translate('expert.memberFirstTurn', { team: expert.name, lead: lead?.name ?? member.name }),
  } : null;
  const handTeam = expert?.kind === 'team' && !chatId ? (input: Parameters<typeof handTeamToNewGroup>[0]['input']) => {
    const userId = getRendererSession()?.user.id;
    if (!folder || !userId || handing) return;
    setHanding(true);
    void handTeamToNewGroup({ draftKey, input, team: expert, folder: { deviceId: folder.deviceId, path: folder.path }, userId })
      .catch((error: unknown) => {
        log.error('[agent-creation] hand a team to its new group failed', { team: expert.id, error: error instanceof Error ? error.message : String(error) });
        toast({ title: translate('expert.teamGroupFailed'), tier: 'error' });
      })
      .finally(() => setHanding(false));
  } : undefined;
  return {
    expert,
    picker: (
      <ComposerExpertPicker
        choice={expert}
        onPick={(next) => expertChoices.set(draftKey, next)}
        disabled={handing}
        onOpenMarket={() => {
          expertChoices.openedMarketFrom({ draftKey, reopen: chatId ? () => openChatOnScreen(chatId, false) : () => navigate('new-session') });
          openAppsLocation({ tab: 'experts' });
        }}
      />
    ),
    composerProps: {
      expert: creation,
      ...(handTeam && { sendWithoutProject: handTeam }),
      // The catalog is read before an expert's agent can be created: its team's members come from it.
      ...(expert && !catalog && { isContextPending: true }),
    },
  };
}

function MemoryReadFailed({ shown, retry }: { shown: boolean; retry: () => void }) {
  const { translate } = useSessionMessages();
  return shown ? <button type="button" className="mb-1 px-2 text-xs underline" onClick={retry}>{translate('sessionDispatch.projectMemoryFailed')}</button> : null;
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
  const place = useAgentFolderChoice({ memoryKey, chatId, initial, required: Boolean(chatId) });
  const team = useAgentExpert(draftKey, chatId, place.choice);
  return (
    <section data-testid={testId} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 items-center justify-center px-4">
        <ComposerEmptyHero
          title={title}
          hint={hint}
          starters={team.expert
            ? team.expert.quickPrompts.map((prompt) => ({ label: prompt, prompt }))
            : (place.choice ? folderPrompts : generalPrompts).map((key) => ({ label: translate(key), prompt: translate(key) }))}
          draftKey={draftKey}
          onStarter={() => { if (dock.current) focusSessionComposer(dock.current); }}
        />
      </div>
      <div className={sessionComposerDockBandClassName}>
        <div ref={dock} className={sessionComposerDockedWidthClassName} data-testid={`${testId}-composer`}>
          <MemoryReadFailed shown={place.readFailed} retry={place.retryReads} />
          <ComposerTray bare projectPicker={null} devicePicker={place.devicePicker} folderPicker={<>{place.folderPicker(lastUsedLabel)}{team.picker}</>} host={place.host}>
            <NewSessionComposer
              // A different computer is a different create target: its agents and models, not the last one's.
              key={place.remote ?? 'local'}
              {...composer}
              draftKey={draftKey}
              {...place.composerProps}
              {...team.composerProps}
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
  /** The chat whose mounts are offered: this group or private chat, or the group a topic is of. */
  groupId: string;
  draftKey: string;
  trailing: ReactNode;
  composer: ComposerExtras;
  onCreated: (result: Created) => void;
}) {
  const place = useAgentFolderChoice({ memoryKey: chatId, chatId: groupId, required: Boolean(groupId && groupId === composer.birthChatId) });
  return (
    <>
      <MemoryReadFailed shown={place.readFailed} retry={place.retryReads} />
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
