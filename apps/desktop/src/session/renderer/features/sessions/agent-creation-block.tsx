import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { observer } from 'mobx-react-lite';
import { queryClient, refreshFailure, useReplica, valueOf } from '@/lib/replica';
import { mountFolder, myMounts, mountsOf } from '@/lib/groups/groupMounts';
import { useThisDeviceId } from '@/store/thisDevice';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { machineLibraryHost } from '@renderer/features/library/library-host';
import { useEnsureMounted } from '@renderer/features/projects/hooks/use-ensure-mounted';
import { loadChatUi } from '@renderer/lib/chat/chat-transcript';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { hostAcceptsWork } from '@shared/remote-hosts';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { toast } from '@renderer/lib/hooks/use-toast';
import { NewSessionComposer } from './new-session-composer';
import { ComposerEmptyHero, starterKeys } from './composer-empty-hero';
import { ComposerTray } from './composer-tray';
import { sessionComposerDockBandClassName, sessionComposerDockedWidthClassName } from './session-composer-styles';
import { ComposerFolderPicker, composerDeviceIds, useComposerFolderBrowse, type ComposerFolder, type ComposerFolderPlace } from './composer-device-folder-pickers';
import { machineComposerProps, useMachineCreateContext } from './use-machine-create-target';
import { agentFolderPlaces, defaultFolder, sameFolder, usableFirst } from './agent-folder-default';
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


type Selection = { deviceId: string | null; folder: ComposerFolder | null };
type ComposerExtras = Omit<Parameters<typeof NewSessionComposer>[0], 'draftKey' | 'workspaceId' | 'onSessionCreated' | 'projectId'>;
type Created = { projectId: string; sessionId: string };

const openFolder = async (machine: string | null, path: string) => (await openFolderProject(machine, path)).folder;

/**
 * 「添加新设备…」 from the folder menu: the computers listed when it was pressed. The first one added after that is picked as
 * soon as it can take work — the computer, with no folder yet (a send then asks for a folder there) — as the computer picker
 * did before it became part of this menu. A computer added anywhere else leaves the choice alone.
 */
function useAddedComputerPick(ids: readonly (string | null)[], usable: (id: string) => boolean, pick: (id: string) => void) {
  const addingFrom = useRef<ReadonlySet<string | null> | null>(null);
  const key = ids.map((id) => `${id}:${id && usable(id) ? 1 : 0}`).join('\u0000');
  useEffect(() => {
    const before = addingFrom.current;
    const added = before ? ids.find((id): id is string => id !== null && !before.has(id) && usable(id)) : undefined;
    if (!added) return;
    addingFrom.current = null;
    pick(added);
  }, [key]);
  return () => { addingFrom.current = new Set(ids); };
}

/**
 * Every Agent is born with a folder (owner 12-04): there is no 「不用文件夹」. One folder picker says the computer too, in a
 * group and outside one (owner 12-06: one component). In a group (`required`) the folders are the group's mounts; outside
 * one, the folder last used, then this computer's mounted folders, then my other computers'. The default is the first that
 * can be used (on `initialDeviceId` when a computer was asked for). With none, nothing is asked until send is pressed
 * (design review 12-05): then the folder menu when a folder here can be used, else the folder dialog (askFolder).
 */
function useAgentFolderChoice({ memoryKey, draftKey, chatId, required = false, initialDeviceId }: { memoryKey: string; draftKey: string; chatId: string | null; required?: boolean; initialDeviceId?: string }) {
  const { translate, locale } = useSessionMessages();
  const [selection, setSelection] = useState<Selection | undefined>();
  const { userId, memory } = useGroupFolderMemory(memoryKey, required);
  const localDeviceId = useThisDeviceId();
  const mountsReading = useReplica(myMounts, []);
  useEffect(() => remoteHostsStore.start(), []);

  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined;
  const mounts = chatId ? mountsOf(valueOf(mountsReading) ?? [], chatId) : [];
  const ownedIds = composerDeviceIds(localDeviceId, locale);
  const places = agentFolderPlaces({
    groupMounts: required ? mounts : null, remembered, mounts: valueOf(mountsReading) ?? [], owned: (id) => ownedIds.includes(id), first: localDeviceId,
  });
  const [unavailable, setUnavailable] = useState<ComposerFolderPlace[]>([]);
  const available = (mount: ComposerFolderPlace) => mount.deviceId === localDeviceId ||
    (ownedIds.includes(mount.deviceId) && hostAcceptsWork(remoteHostsStore.device(mount.deviceId)));
  const defaultPlace = defaultFolder(initialDeviceId ? places.filter((place) => place.deviceId === initialDeviceId) : places, remembered,
    (mount) => available(mount) && !unavailable.some((failed) => sameFolder(failed, mount)));
  const waitingForDevices = places.some((mount) => mount.deviceId !== localDeviceId) && !remoteHostsStore.hasReadDevices;
  const waiting = !selection && (memory.state === 'unknown' || !localDeviceId || mountsReading.state === 'unknown' || waitingForDevices);
  const readFailed = !selection && Boolean(refreshFailure(memory) || refreshFailure(mountsReading));
  const missing = !required && !selection && Boolean(remembered && !ownedIds.includes(remembered.deviceId));
  const deviceId = selection ? selection.deviceId : defaultPlace?.deviceId ?? initialDeviceId ?? localDeviceId;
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
  const connecting = Boolean(path && remote && remoteHostsStore.connectionState(remote) === 'connecting');
  // Opening can create the workspace. Execute that command once for the chosen host/path.
  const opening = useMutation({
    mutationFn: async (place: ComposerFolderPlace & { machine: string | null }) => ({
      ...await openFolder(place.machine, place.path), deviceId: place.deviceId, path: place.path,
    }),
    onError: (error, place) => {
      log.warn('[agent-creation] could not open the default folder', { error });
      setUnavailable(previous => [...previous, place]);
    },
  }, queryClient);
  const openDefault = opening.mutate;
  useEffect(() => {
    if (deviceId && path && !connecting) openDefault({ deviceId, path, machine: remote });
  }, [deviceId, path, remote, connecting, openDefault]);
  const opened = opening.data;
  const choice = selection ? selection.folder : path && sameFolder(opened, defaultPlace) ? opened : null;
  const target = choice?.projectId;
  useEnsureMounted(target ? [target] : []);
  const context = useMachineCreateContext(remote ? { deviceId: remote, projectId: target, draftKey } : null);
  // No folder yet is not pending: the person may write and press send, and is asked then (askFolder).
  const pending = Boolean(waiting || readFailed || browse.browsing || (path && !choice));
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
    // A computer picked with no folder yet (one just added): its folders are browsed; otherwise the menu, when it offers one.
    if (!(selection && !selection.folder) && places.some(available)) setMenuOpen(true);
    else answer(browse.browse(remote));
  });

  const pickFolder = (folder: ComposerFolderPlace) => { answer(browse.pick(folder)); };
  const addingMachine = useAddedComputerPick(ownedIds, (id) => hostAcceptsWork(remoteHostsStore.device(id)), (id) => {
    setSelection({ deviceId: id, folder: null });
    browse.clearFailed();
    setMountFailed(false);
  });
  return {
    choice,
    remote,
    host: context?.host ?? machineLibraryHost(null),
    readFailed,
    retryReads: () => { void retryGroupFolderMemory(required ? memoryKey : undefined); void myMounts.refresh(); },
    folderPicker: (lastUsedLabel?: string) => (
      <ComposerFolderPicker
        folders={usableFirst(places, available)}
        choice={choice}
        machine={selection && !selection.folder ? selection.deviceId : null}
        lastUsed={remembered?.path ? { deviceId: remembered.deviceId, path: remembered.path } : undefined}
        available={available}
        lastUsedLabel={lastUsedLabel}
        onPick={pickFolder}
        onBrowse={(machine) => answer(browse.browse(machine))}
        onAddMachine={addingMachine}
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
        blockReason: mountFailed ? translate('groupAgent.folderMountFailed') : browse.failed ? translate('groupAgent.folderFailed')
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
  initialDeviceId,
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
  /** A computer asked for before the block opened: the default folder is one on it. */
  initialDeviceId?: string;
  onCreated?: (result: Created) => void;
  composer?: ComposerExtras;
  testId: string;
}) {
  const { translate } = useSessionMessages();
  // @@@warm-transcript - creating opens the new agent's page, whose transcript mounts before first paint only once
  // session-chat-ui is in memory (`loadChatUi`). Load it while the person writes, so the page's first frame already
  // has the first message, ❌ a few frames of header and empty body on the first creation of an app run (gugu-dev#2315).
  useEffect(() => { void loadChatUi(); }, []);
  const dock = useRef<HTMLDivElement>(null);
  const place = useAgentFolderChoice({ memoryKey, draftKey, chatId, initialDeviceId, required: Boolean(chatId) });
  const team = useAgentExpert(draftKey, chatId, place.choice);
  return (
    <section data-testid={testId} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 items-center justify-center px-4">
        <ComposerEmptyHero
          title={title}
          hint={hint}
          starters={team.expert
            ? team.expert.quickPrompts.map((prompt) => ({ label: prompt, prompt }))
            : starterKeys(Boolean(place.choice)).map((key) => ({ label: translate(key), prompt: translate(key) }))}
          draftKey={draftKey}
          onStarter={() => { if (dock.current) focusSessionComposer(dock.current); }}
        />
      </div>
      <div className={sessionComposerDockBandClassName}>
        <div ref={dock} className={sessionComposerDockedWidthClassName} data-testid={`${testId}-composer`}>
          <MemoryReadFailed shown={place.readFailed} retry={place.retryReads} />
          <ComposerTray bare projectPicker={null} devicePicker={null} folderPicker={<>{place.folderPicker(lastUsedLabel)}{team.picker}</>} host={place.host}>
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
  const place = useAgentFolderChoice({ memoryKey: chatId, draftKey, chatId: groupId, required: Boolean(groupId && groupId === composer.birthChatId) });
  return (
    <>
      <MemoryReadFailed shown={place.readFailed} retry={place.retryReads} />
      <ComposerTray projectPicker={null} devicePicker={null} folderPicker={<>{place.folderPicker()}{trailing}</>} host={place.host}>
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
