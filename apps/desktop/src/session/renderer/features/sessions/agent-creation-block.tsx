import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { observer } from 'mobx-react-lite';
import { queryClient } from '@/lib/replica';
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit';
import { useAgentLimit } from '@/lib/usage/useLimitItems';
import { resourceUsage } from '@/lib/usage/resources';
import { AgentCapacity } from '@/components/usage/AgentCapacity';
import { useHomeLimitKeys } from '@/components/usage/useHomeLimitKeys';
import { mountFolder } from '@/lib/groups/groupMounts';
import { useThisDeviceId } from '@/store/thisDevice';
import { focusSessionComposer } from '@renderer/features/sidebar/session-keyboard-nav';
import { LibraryHostProvider, machineLibraryHost } from '@renderer/features/library/library-host';
import { useEnsureMounted } from '@renderer/features/projects/hooks/use-ensure-mounted';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { hostAcceptsWork } from '@shared/remote-hosts';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { toast } from '@renderer/lib/hooks/use-toast';
import { useCreationIdentity } from './creation-identity';
import { NewSessionComposer } from './new-session-composer';
import { composerDrafts } from './composer-drafts';
import { AgentCreationBody, CreationRoleSetting, CreationSetting, type CreationIntro } from './agent-creation-body';
import { ComposerTray } from './composer-tray';
import { ComposerFolderPicker, composerDeviceIds, useComposerFolderBrowse, type ComposerFolderPlace } from './composer-device-folder-pickers';
import { machineComposerProps, useMachineCreateContext } from './use-machine-create-target';
import { agentHasFolder, sameFolder, usableFirst } from './agent-folder-default';
import { MemoryReadFailed, useAgentPlaces, useGroupFolderRemoval } from './agent-place';
import { openFolderProject } from './open-folder-project';
import { noteGroupAgentFolder, rememberGroupFolder } from './group-agent-folder';
import { isInstalled } from '@/lib/experts';
import { openAppsLocation } from '@renderer/features/apps/apps-location';
import { openChatOnScreen } from '@renderer/features/chats/open-chat';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import type { CreatedSession } from './create-session-modal/use-create-session-callback';
import { useExpertCatalog } from '@renderer/features/apps/market-experts';
import { ComposerExpertPicker } from './composer-expert-picker';
import { expertChoices, pickExpert } from './expert-choice';


type ComposerExtras = Omit<Parameters<typeof NewSessionComposer>[0], 'draftKey' | 'workspaceId' | 'onSessionCreated' | 'projectId'>;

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
 * one, the folders mounted on my Agents’ private chats are offered, with the last used one first. The default is the first that
 * can be used (on `initialDeviceId` when a computer was asked for). With none, nothing is asked until send is pressed
 * (design review 12-10): then the same folder menu, including when the list is empty (askFolder).
 */
function useAgentFolderChoice({ memoryKey, draftKey, chatId, required = false, initialDeviceId, onAskFolder }: { onAskFolder?: () => void; memoryKey: string; draftKey: string; chatId: string | null; required?: boolean; initialDeviceId?: string }) {
  const { translate, locale } = useSessionMessages();
  // In the draft, not here: a send that fails comes back to a remounted box, which keeps the folder picked like the words.
  const draft = composerDrafts.forKey(draftKey);
  const selection = draft.folderSelection;
  const localDeviceId = useThisDeviceId();
  useEffect(() => remoteHostsStore.start(), []);
  const ownedIds = composerDeviceIds(localDeviceId, locale);
  const [unavailable, setUnavailable] = useState<ComposerFolderPlace[]>([]);
  const { userId, remembered, mounts, places, available, waiting: placesWaiting, readFailed: placesReadFailed, retry: retryReads, defaultPlace } = useAgentPlaces({
    chatId, memoryKey, required, initialDeviceId, excluded: unavailable,
    devices: {
      read: remoteHostsStore.hasReadDevices, local: localDeviceId,
      owned: (id) => ownedIds.includes(id), accepts: (id) => hostAcceptsWork(remoteHostsStore.device(id)),
    },
  });
  // The starters follow it (agentHasFolder, the phone's the same): unknown while the place is unread; the opened
  // workspace is needed only to send (pending below).
  const hasFolder = agentHasFolder({
    picked: selection ? Boolean(selection.folder) : undefined, defaultPlace,
    mounts: placesWaiting ? undefined : mounts, thisComputer: localDeviceId ?? undefined,
    rosterRead: remoteHostsStore.hasReadDevices,
  });
  const waiting = !selection && (placesWaiting || !localDeviceId);
  const readFailed = !selection && placesReadFailed;
  const missing = !chatId && !selection && !waiting && !defaultPlace && Boolean(remembered && mounts.some(mount => sameFolder(mount, remembered)) && !ownedIds.includes(remembered.deviceId));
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
    draft.setFolderSelection({ deviceId: picked.deviceId, folder: picked });
  });
  const path = !selection && !waiting && !missing ? defaultPlace?.path : undefined;
  const connecting = Boolean(path && remote && remoteHostsStore.connectionState(remote) === 'connecting');
  // Opening can create the workspace. Execute that command once for the chosen host/path.
  const opening = useMutation({
    // This computer answers for its own folder with the backend link down too. Another one waits for the link: asked
    // without it, the open fails and the folder is passed over as one that cannot be opened.
    networkMode: remote ? 'online' : 'always',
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
  // The trigger names the default as soon as it is known; the send alone waits for it to open (`pending`), which on
  // another computer is several round trips.
  const named = selection ? selection.folder : path ? defaultPlace : null;
  const target = choice?.projectId;
  useEnsureMounted(target ? [target] : []);
  const context = useMachineCreateContext(remote ? { deviceId: remote, projectId: target, draftKey } : null);
  // No folder yet is not pending: the person may write and press send, and is asked then (askFolder).
  const pending = Boolean(waiting || browse.browsing || (path && !choice));
  // A send with no folder opens the existing menu, even with no usable folders or a newly added computer.
  // It answers whether one was chosen; the send waits for it (NewSessionComposer), and a cancel leaves the words as they are.
  const [menuOpen, setMenuOpen] = useState(false);
  const composerRef = useRef<HTMLDivElement>(null);
  const asking = useRef<((chosen: boolean) => void) | null>(null);
  const answer = (chosen: Promise<boolean> | boolean) => {
    const reply = asking.current;
    asking.current = null;
    void Promise.resolve(chosen).then((value) => reply?.(value));
  };
  const askFolder = () => new Promise<boolean>((resolve) => {
    answer(false);
    asking.current = resolve;
    setMenuOpen(true);
    onAskFolder?.();
  });

  const removal = useGroupFolderRemoval(required ? chatId : null, mounts, folder => {
    if (sameFolder(draft.folderSelection?.folder, folder)) draft.setFolderSelection(undefined);
  });
  const pickFolder = (folder: ComposerFolderPlace) => { answer(browse.pick(folder)); };
  const addingMachine = useAddedComputerPick(ownedIds, (id) => hostAcceptsWork(remoteHostsStore.device(id)), (id) => {
    draft.setFolderSelection({ deviceId: id, folder: null });
    browse.clearFailed();
    setMountFailed(false);
  });
  return {
    choice,
    deviceId,
    hasFolder,
    remote,
    host: context?.host ?? machineLibraryHost(null),
    readFailed,
    retryReads,
    folderPicker: (lastUsedLabel?: string) => (
      <>
        <ComposerFolderPicker
          onRemove={remoteHostsStore.hasReadDevices ? removal.request : undefined}
          folders={usableFirst(places, available)}
          choice={named}
          machine={selection && !selection.folder ? selection.deviceId : null}
          lastUsed={remembered?.path ? { deviceId: remembered.deviceId, path: remembered.path } : undefined}
          available={available}
          lastUsedLabel={lastUsedLabel}
          onPick={pickFolder}
          onBrowse={(machine) => answer(browse.browse(machine))}
          onAddMachine={addingMachine}
          open={menuOpen}
          needsFolder={!choice && !pending && !menuOpen && composerDrafts.hasInput(draftKey)}
          unread={waiting}
          // Runs after the closing animation, when the next menu may already be open and own the focus.
          finalFocus={() => { if (composerRef.current && document.activeElement === document.body) focusSessionComposer(composerRef.current); return false; }}
          onOpenChange={(open) => { setMenuOpen(open); if (!open) answer(false); }}
          canBrowse={browse.canBrowse}
          disabled={browse.browsing}
        />
        {removal.dialog}
      </>
    ),
    composerProps: {
      composerRef,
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
      if (!choice) return;
      const saved = { deviceId: choice.deviceId, path: choice.path };
      // In a group the host saves it (`birthFolder`); elsewhere this page does.
      if (required) { noteGroupAgentFolder(memoryKey, saved); return; }
      if (!userId) return;
      void rememberGroupFolder(userId, memoryKey, saved).catch((error: unknown) => {
        log.warn('[agent-creation] could not remember the folder', { error });
        toast({ title: translate('session.newSessionMemoryNotSaved'), tier: 'warning' });
      });
    },
  };
}

/**
 * The expert a new agent is created carrying (dev management msg:2fdb9cd1): the chip after the folder picker, kept with
 * the draft (`expertChoices`).
 */
function useAgentExpert(draftKey: string, chatId: string | null) {
  const { navigate } = useNavigate();
  const catalog = useExpertCatalog();
  // The pick as the catalog has it now: in the UI language of this moment, not the one it was picked in.
  const picked = expertChoices.get(draftKey);
  const expert = picked ? catalog?.byId[picked.id] ?? picked : null;
  return {
    expert,
    picker: (
      <ComposerExpertPicker
        choice={expert}
        onPick={(next) => pickExpert(draftKey, next)}
        onOpenMarket={() => {
          expertChoices.openedMarketFrom({ draftKey, reopen: chatId ? () => openChatOnScreen(chatId, false) : () => navigate('new-session') });
          openAppsLocation({ tab: 'experts' });
        }}
      />
    ),
    composerProps: {
      expert,
      // An expert's agent can be created once the account has the expert: one picked in the market is on its way (pickExpert).
      ...(expert && !(catalog && isInstalled(expert)) && { isContextPending: true }),
    },
  };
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
  lastUsedLabel,
  initialDeviceId,
  onAskFolder,
  onCreated,
  composer,
  intro,
  testId,
}: {
  /** Where the last device and folder are remembered (group: its chat id). */
  memoryKey: string;
  /** The group whose mounts are offered and lead the default; none = folders mounted for standalone tasks. */
  chatId?: string | null;
  draftKey: string;
  title: string;
  lastUsedLabel: string;
  /** A computer asked for before the block opened: the default folder is one on it. */
  initialDeviceId?: string;
  /** A send with no folder has just opened the folder menu. */
  onAskFolder?: () => void;
  onCreated?: (result: CreatedSession) => void;
  composer?: ComposerExtras;
  /** Takes the place of the title and the starters (the first screen), unless an expert is picked: it brings its own prompts. */
  intro?: CreationIntro;
  testId: string;
}) {
  const place = useAgentFolderChoice({ memoryKey, draftKey, chatId, initialDeviceId, required: Boolean(chatId), onAskFolder });
  const identity = useCreationIdentity();
  const [accessHost, setAccessHost] = useState<HTMLDivElement | null>(null);
  const [selectorHost, setSelectorHost] = useState<HTMLDivElement | null>(null);
  const showSettings = !composer?.tourTask && title !== undefined;
  const carried = useAgentExpert(draftKey, chatId);
  const draft = composerDrafts.forKey(draftKey);
  // An unanswered creation may already exist. Leave its reconciliation path available.
  const settled = !draft.creating && !draft.unanswered.length;
  const homeKeys = useHomeLimitKeys();
  // The home page reads the meter with its groups card whether or not a creation is settled: that read takes both
  // warnings, so this one has to be able to show.
  const read = useAgentLimit(settled || !chatId, !chatId, chatId ? undefined : homeKeys);
  const limit = settled ? read : { ...read, full: false };
  const failure = draft.deliveryError;
  const refusal = failure?.kind === 'raw' ? resourceLimitMessage(failure.detail) : null;
  useEffect(() => { if (refusal) void resourceUsage.refresh(null); }, [refusal]);
  const shownRefusal = limit.full && refusal === limit.item?.message ? refusal : null;
  return (
    <AgentCreationBody identity={composer?.tourTask ? undefined : identity.editor} testId={testId} title={title} draftKey={draftKey}
      hasFolder={place.hasFolder} prompts={carried.expert?.quickPrompts}
      intro={carried.expert ? undefined : intro}
     
      // On the line of the words in the box below, as the chips are (sessionComposerChipRowClassName).
      notice={<>
        <AgentCapacity limit={limit} refusal={shownRefusal} onArchived={() => {
          if (shownRefusal && draft.deliveryError === failure) draft.setDeliveryError(null);
        }} />
        <MemoryReadFailed shown={place.readFailed} retry={place.retryReads} className="px-[23px] text-start" />
      </>}
      controls={showSettings ? <>
        <CreationSetting field="place" missing={!place.deviceId}>{place.folderPicker(lastUsedLabel)}</CreationSetting>
        <div ref={setSelectorHost} className="contents" />
        <CreationSetting field="expert">{carried.picker}</CreationSetting>
        <CreationRoleSetting />
        <div ref={setAccessHost} className="contents" />
      </> : <>{place.folderPicker(lastUsedLabel)}{carried.picker}</>}>
      <LibraryHostProvider value={place.host}>
        <NewSessionComposer
          // A different computer is a different create target: its agents and models, not the last one's.
          key={place.remote ?? 'local'}
          {...composer}
          selectorHost={showSettings ? { primary: selectorHost, access: accessHost } : undefined}
          agentName={composer?.tourTask ? undefined : identity.name}
          savePicture={composer?.tourTask ? undefined : identity.savePicture}
          draftKey={draftKey}
          {...place.composerProps}
          {...carried.composerProps}
          blocked={place.composerProps.blocked || limit.full}
          refusalShown={!!shownRefusal}
          onSessionCreated={(result) => {
            void resourceUsage.refresh(null);
            place.remember();
            onCreated?.(result);
          }}
        />
      </LibraryHostProvider>
    </AgentCreationBody>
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
  onCreated: (result: CreatedSession) => void;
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
