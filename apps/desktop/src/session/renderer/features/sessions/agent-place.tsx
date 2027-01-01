import { useRef, useState } from 'react';
import { AskSheet, AskText } from '@/components/ui/Ask';
import { Button } from '@/components/ui/Button';
import { rendererLogger } from '@/lib/log';
import { refreshFailure, valueOf } from '@/lib/replica';
import { myMounts, unmountFolder, useAgentCreationMounts } from '@/lib/groups/groupMounts';
import { ChevronDown, Folder } from '@/lib/icons';
import { cn } from '@/lib/cn';
import { Unknown } from '@/components/ui/Unknown';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { agentFolderPlaces, defaultFolder, sameFolder } from './agent-folder-default';
import { retryGroupFolderMemory, useGroupFolderMemory } from './group-agent-folder';
import { sessionComposerTrayTriggerClassName } from './session-composer-styles';
import type { ComposerFolderPlace } from './composer-device-folder-pickers';

/**
 * The computers a new Agent can be placed on, as the caller's device list has them. The desktop's session page reads the
 * account's device table through the remote-hosts bridge (it is its own React root); the phone reads the same table from
 * the devices store. Both are the same rows and the same online rule (`deviceAcceptsWork`).
 */
export type AgentPlaceDevices = {
  /** The device list has been read; until then a folder on another computer cannot be judged. */
  read: boolean;
  /** This computer (always usable; its folders need no device list), none on the phone. */
  local: string | null;
  /** One of my computers a folder may be offered on. */
  owned: (deviceId: string) => boolean;
  /** That computer takes work now. */
  accepts: (deviceId: string) => boolean;
};

/**
 * Where a new Agent starts, on the desktop and the phone alike (owner 12-04: every Agent is born with a folder; 12-06: one
 * component): the folders offered (a group's mounts in a group; outside one, the folders on my Agents' private chats, the
 * remembered one first) and the default, the first one that can be used. While the memory, the mounts or (for a folder on
 * another computer) the device list are still unread there is no default yet — `waiting`, drawn as an unknown slot —
 * ❌ a guess that is replaced a moment later.
 */
export function useAgentPlaces({ chatId, memoryKey, required, devices, initialDeviceId, excluded = [] }: {
  chatId: string | null;
  /** Where the last folder is remembered (a group: its chat id). */
  memoryKey: string;
  required: boolean;
  devices: AgentPlaceDevices;
  /** A computer asked for before the page opened: the default is a folder on it. */
  initialDeviceId?: string;
  /** Folders that failed to open here: not the default any more. */
  excluded?: readonly ComposerFolderPlace[];
}) {
  const { userId, memory } = useGroupFolderMemory(memoryKey, required);
  const remembered = memory.state === 'value' && !memory.error ? memory.value : undefined;
  const mountsReading = useAgentCreationMounts(chatId);
  const mounts = valueOf(mountsReading) ?? [];
  const places = chatId ? mounts : agentFolderPlaces(mounts, { remembered, owned: devices.owned, first: devices.local });
  const available = (place: ComposerFolderPlace) => place.deviceId === devices.local || (devices.owned(place.deviceId) && devices.accepts(place.deviceId));
  const waiting = memory.state === 'unknown' || mountsReading.state === 'unknown' ||
    (!devices.read && places.some((place) => place.deviceId !== devices.local));
  const candidates = initialDeviceId ? places.filter((place) => place.deviceId === initialDeviceId) : places;
  // A read that failed is said, with a retry (`retry`); ❌ read as "nothing remembered" and the first folder chosen.
  const readFailed = Boolean(refreshFailure(memory) || refreshFailure(mountsReading));
  const defaultPlace = waiting || readFailed ? undefined
    : defaultFolder(candidates, remembered, (place) => available(place) && !excluded.some((failed) => sameFolder(failed, place)));
  return {
    userId,
    remembered,
    mounts,
    places,
    available,
    /**
     * The one answer both pages use for whether the choice and the send wait: only while the place is unread. A read
     * that failed (`readFailed`) holds back the default, ❌ a folder picked by hand or its send: that folder does not
     * depend on what is remembered (review 12-18).
     */
    waiting,
    readFailed,
    // The read that failed is read again; one that is fine is left as it is.
    retry: () => {
      if (refreshFailure(memory)) void retryGroupFolderMemory(required ? memoryKey : undefined);
      if (refreshFailure(mountsReading)) void myMounts.refresh();
    },
    defaultPlace,
  };
}

export const agentPlaceTriggerClassName = cn(sessionComposerTrayTriggerClassName,
  'hover:bg-[color-mix(in_srgb,var(--em-foreground)_5%,transparent)] active:bg-transparent data-popup-open:bg-transparent');

/** The words of the place trigger, desktop and phone: 「computer · folder」, the unknown slot while the place is unread. */
export function AgentPlaceTriggerContent({ label }: { label: string | null }) {
  return <>
    <Folder className="size-3 shrink-0" aria-hidden />
    {label === null ? <Unknown className="w-20" /> : <span className="truncate">{label}</span>}
    <ChevronDown className="size-3 shrink-0" aria-hidden />
  </>;
}

/** A place read that failed, said with its retry (`useAgentPlaces().readFailed` / `retry`): the desktop's and the phone's. */
export function MemoryReadFailed({ shown, retry, className }: { shown: boolean; retry: () => void; className?: string }) {
  const { translate } = useSessionMessages();
  return shown ? <button type="button" className={cn('mb-1 px-2 text-xs underline', className)} data-testid="place-read-failed" onClick={retry}>{translate('sessionDispatch.projectMemoryFailed')}</button> : null;
}

/** Removing a group mount only needs the account service, even if its computer cannot take work. */
export function useGroupFolderRemoval(chatId: string | null, mounts: readonly ComposerFolderPlace[], removed: (folder: ComposerFolderPlace) => void) {
  const { translate } = useSessionMessages();
  const [target, setTarget] = useState<{ group: string; folder: ComposerFolderPlace; computer: string }>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const close = () => { if (!writing.current) setTarget(undefined); };
  const current = target && target.group === chatId && mounts.some(place => sameFolder(place, target.folder));
  const confirm = async () => {
    if (!target || !current || writing.current) return;
    writing.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const { deviceId, path } = target.folder;
      await unmountFolder({ chatId: target.group, deviceId, path });
      removed(target.folder);
      setTarget(undefined);
    } catch (error) {
      rendererLogger('agent-creation').warn({ error }, 'could not remove group folder');
      setFailed(true);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };
  return {
    request: chatId ? (folder: ComposerFolderPlace, computer: string) => {
      setFailed(false);
      setTarget({ group: chatId, folder, computer });
    } : undefined,
    dialog: target && current ? (
      <AskSheet title={translate('groupAgent.removeFolderTitle')} testId="group-folder-removal" onClose={close}
        actions={<>
          <Button disabled={busy} onClick={close}>{translate('common.cancel')}</Button>
          <Button variant="danger" data-testid="confirm-group-folder-removal" disabled={busy} onClick={confirm}>{translate('groupAgent.removeFolder')}</Button>
        </>}>
        <AskText className="break-all">{target.computer} · {target.folder.path}</AskText>
        <AskText>{translate('groupAgent.removeFolderHint')}</AskText>
        {failed && <AskText tone="danger">{translate('groupAgent.removeFolderFailed')}</AskText>}
      </AskSheet>
    ) : null,
  };
}
