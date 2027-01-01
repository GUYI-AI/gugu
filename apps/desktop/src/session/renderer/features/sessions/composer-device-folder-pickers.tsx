import { useContext, useRef, useState, type ComponentProps } from 'react';
import { Combobox, menuShowsSearch } from '@gugu/session-ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { Cloud, Folder, Monitor, Plus } from '@/lib/icons';
import { useCloudComputerEntry } from '@/components/cloudComputer/entry';
import { openAppsLocation } from '@renderer/features/apps/apps-location';
import { cn } from '@/lib/cn';
import { DropdownMenu, MenuItem, MenuRowName, MenuSearch, MenuSeparator, MenuSubmenu, menuRowStateClassName, pinnedMenuFooterClassName, searchableMenuClassName, useMenuSearch } from '@/components/ui/Menu';
import { rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { useThisDeviceId } from '@/store/thisDevice';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { hostAcceptsWork } from '@shared/remote-hosts';
import { canBrowseFolders, machineUnavailableReason } from '@renderer/features/remote-hosts/connection-status';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { sameFolder } from './agent-folder-default';
import { AgentPlaceTriggerContent } from './agent-place';
import { sessionComposerTrayTriggerClassName } from './session-composer-styles';
import { basenameFromAnyPath } from '@shared/path-name';

/**
 * The picker above an agent-creation composer: one folder menu that says the computer too, each folder with its computer
 * under it (owner 12-03 in a group; 12-06 the New Agent page alike, one component). Each page owns where its folder list
 * comes from and what picking one means.
 */
/** A folder on one of my computers, by its path (a group's mount, the remembered one, a browsed one). */
export type ComposerFolderPlace = { deviceId: string; path: string };
/** The place resolved to the engine's workspace there (`openFolderProject`): what an agent is created in. */
export type ComposerFolder = ComposerFolderPlace & { projectId: string; workspaceId: string };

const folderName = (path: string) => basenameFromAnyPath(path) || path;


/** The computers this account can create an agent on: this one first, then the pickable machines. */
export function composerDeviceIds(localDeviceId: string | null, locale: string): (string | null)[] {
  return [localDeviceId, ...remoteHostsStore.pickableMachineIds(locale)];
}

function useComposerDeviceLabel() {
  const { translate } = useSessionMessages();
  const localDeviceId = useThisDeviceId();
  return (id: string | null) => !id || id === localDeviceId
    ? translate('session.deviceLocal')
    : remoteHostsStore.device(id)?.label ?? id;
}

/**
 * My computers as menu rows, this one first: every device on the account is listed, and one that is not online right now
 * reads dimmed and says so. The cloud computer there is not yet one of them closes the list. Then 「添加新设备…」 (Settings →
 * Devices, straight to the add step), hidden where this build cannot add one.
 */
const ComposerMachineRows = observer(function ComposerMachineRows({ ids, unavailable, onPick, onAdd }: {
  ids: readonly (string | null)[];
  unavailable: (id: string | null) => boolean;
  onPick: (id: string | null) => void;
  onAdd?: () => void;
}) {
  const { translate } = useSessionMessages();
  const labelOf = useComposerDeviceLabel();
  const localDeviceId = useThisDeviceId();
  const statusOf = (id: string | null) => {
    if (!id || id === localDeviceId) return undefined;
    const device = remoteHostsStore.device(id);
    if (hostAcceptsWork(device)) return undefined;
    const state = remoteHostsStore.connectionState(id);
    if (state === 'offline' && device?.signInExpiredAt === undefined) return translate('session.deviceOffline');
    return machineUnavailableReason(state, labelOf(id), translate, undefined, device?.signInExpiredAt);
  };
  const { search, shown } = useMenuSearch(ids, labelOf);
  return (
    <>
      {search ? <MenuSearch {...search} /> : null}
      {shown.map((id) => {
        const status = statusOf(id);
        return (
        <MenuItem
          key={id ?? 'local'}
          className={status ? 'text-(--em-foreground-muted)' : undefined}
          icon={<Monitor size={14} />}
          title={status && `${labelOf(id)} · ${status}`}
          disabled={unavailable(id)}
          onClick={() => onPick(id)}
        >
          {status ? <MenuRowName state={<span className={menuRowStateClassName}>{status}</span>}>{labelOf(id)}</MenuRowName> : labelOf(id)}
        </MenuItem>
        );
      })}
      <CloudComputerMenuItem />
      {remoteHostsStore.canAddMachine ? (
        <>
          <MenuSeparator />
          <MenuItem icon={<Plus size={14} />} data-testid="machine-picker-add" onClick={() => { onAdd?.(); remoteHostsStore.openAddMachine(); }}>{translate('session.deviceAdd')}</MenuItem>
        </>
      ) : null}
    </>
  );
});

/** 通到市场里的「云电脑」;不该给时什么都不画。还没有能用的那台,所以画得比旁边的行暗。 */
function CloudComputerMenuItem() {
  const cloud = useCloudComputerEntry();
  if (!cloud) return null;
  return (
    <MenuItem icon={<Cloud size={14} className="text-(--em-foreground-muted)" />} data-testid="folder-menu-cloud-computer" onClick={() => openAppsLocation({ tab: 'computer' })}>
      <span className="flex items-baseline justify-between gap-3">
        <span className="text-(--em-foreground-muted)">{cloud.label}</span>
        {cloud.hint && <span className="text-[length:var(--font-caption)] text-(--em-foreground-muted)">{cloud.hint}</span>}
      </span>
    </MenuItem>
  );
}

export function ComposerFolderPicker({ folders, choice, machine, lastUsed, lastUsedLabel, available, onPick, onRemove, onBrowse, onAddMachine, canBrowse, disabled, open, onOpenChange, needsFolder, unread, finalFocus }: {
  /** The folders offered, on any of my computers. */
  folders: readonly ComposerFolderPlace[];
  choice: ComposerFolderPlace | null | undefined;
  /** A computer picked with no folder yet (one just added here): the trigger names it. */
  machine?: string | null;
  /** The remembered folder's path, marked with `lastUsedLabel` (the caller puts it first). */
  lastUsed?: ComposerFolderPlace;
  /** A folder whose computer cannot be used now reads dimmed and cannot be picked. */
  available: (folder: ComposerFolderPlace) => boolean;
  lastUsedLabel?: string;
  onPick: (folder: ComposerFolderPlace) => void;
  onRemove?: (folder: ComposerFolderPlace, computer: string) => void;
  /** 「选其他文件夹…」 on that computer (null = this one). */
  onBrowse: (machine: string | null) => void;
  /** 「添加新设备…」 was pressed here. */
  onAddMachine?: () => void;
  canBrowse: (machine: string | null) => boolean;
  disabled?: boolean;
  /** Content is ready but still needs a folder; the caller excludes pending and open states. */
  needsFolder?: boolean;
  /** The place is not read yet: the trigger holds the unknown slot. */
  unread?: boolean;
  finalFocus?: ComponentProps<typeof DropdownMenu.Content>['finalFocus'];
  /** Opened by the caller too (a send with no folder asks here); omitted, the menu keeps its own open state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { translate, locale } = useSessionMessages();
  const layout = useContext(Combobox.Layout);
  const labelOf = useComposerDeviceLabel();
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const localDeviceId = useThisDeviceId();
  const machineOf = (id: string | null) => (id && id !== localDeviceId ? id : null);
  const visible = folders.filter((folder) => !query || folder.path.toLowerCase().includes(query));
  // What the trigger says, and its accessible name (the phone's trigger the same): the place, unknown while unread.
  const label = unread ? null : choice ? `${labelOf(choice.deviceId)} · ${folderName(choice.path)}`
    : machine ? `${labelOf(machine)} · ${translate('groupAgent.chooseFolder')}` : translate('groupAgent.chooseFolder');
  return (
    <DropdownMenu.Root open={open} onOpenChange={(next) => { if (!next) setSearch(''); onOpenChange?.(next); }}>
      <DropdownMenu.Trigger
        className={cn(sessionComposerTrayTriggerClassName, choice && 'text-(--em-foreground)', needsFolder && 'bg-[color-mix(in_srgb,var(--em-foreground)_5%,transparent)]')}
        data-testid="group-agent-folder-trigger"
        aria-label={label ?? translate('groupAgent.chooseFolder')}
        title={choice?.path}
        disabled={disabled}
      >
        <AgentPlaceTriggerContent label={label} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side={layout?.side ?? 'top'} align={layout?.align ?? 'start'} sideOffset={layout?.sideOffset}
        className={cn(searchableMenuClassName, 'flex flex-col overflow-clip', layout?.className)} finalFocus={finalFocus}>
        {menuShowsSearch(folders.length) && <MenuSearch
          className="static shrink-0"
          value={search}
          onChange={setSearch}
          placeholder={translate('groupAgent.chooseFolder')}
          empty={Boolean(query) && visible.length === 0}
          noResults={translate('groupAgent.noFoldersMatch')}
        />}
        {/* Only the rows own the scrollbar; the search and action dividers keep the full surface width. */}
        <div role="presentation" data-slot="folder-menu-list" className="min-h-0 overflow-x-hidden overflow-y-auto">
          {visible.map((folder) => {
            const offline = !available(folder);
            const lastUsedHere = sameFolder(lastUsed, folder) ? lastUsedLabel : undefined;
            const key = JSON.stringify([folder.deviceId, folder.path]);
            const option = (
              <MenuItem
                key={key}
                className="items-start [&>svg]:h-5"
                icon={<Folder size={14} />}
                data-testid="group-agent-folder-option"
                tooltip={<><div>{folder.path}</div><div>{labelOf(folder.deviceId)}</div></>}
                checked={sameFolder(choice, folder)}
                disabled={offline}
                onClick={() => onPick(folder)}
              >
                <span className="block truncate">{folderName(folder.path)}</span>
                {offline ? (
                  <span className="block text-[length:var(--font-caption)]">
                    <MenuRowName state={[translate('session.deviceOffline'), lastUsedHere].filter(Boolean).join(' · ')}>
                      {labelOf(folder.deviceId)}
                    </MenuRowName>
                  </span>
                ) : (
                  <span className="block truncate text-[length:var(--font-caption)] text-(--em-foreground-muted)">
                    {labelOf(folder.deviceId)}
                    {lastUsedHere ? <> · {lastUsedHere}</> : null}
                  </span>
                )}
              </MenuItem>
            );
            if (!offline || !onRemove) return option;
            return (
              <div key={key} role="presentation" className="flex items-center">
                <div className="min-w-0 flex-1">{option}</div>
                <MenuItem danger className="w-auto shrink-0" data-testid="remove-group-folder"
                  onClick={() => onRemove(folder, labelOf(folder.deviceId))}>
                  {translate('groupAgent.removeFolder')}
                  <span className="sr-only"> {labelOf(folder.deviceId)} · {folder.path}</span>
                </MenuItem>
              </div>
            );
          })}
        </div>
        {/* The folder says its computer, so there is no computer picker beside it: another folder is browsed on the computer
            picked here, and a computer is added here too (owner 12-03, one menu). Pinned under the list: however many
            folders there are, a new one is always one click away. */}
        <div className={cn('static shrink-0', folders.length > 0 && pinnedMenuFooterClassName)}>
          <MenuSubmenu icon={folders.length ? <span aria-hidden /> : undefined} label={translate(folders.length ? 'groupAgent.otherFolder' : 'groupAgent.chooseFolderMenu')} data-testid="group-agent-other-folder" fitRows>
            <ComposerMachineRows ids={composerDeviceIds(localDeviceId, locale)} unavailable={(id) => !canBrowse(machineOf(id))} onPick={(id) => onBrowse(machineOf(id))} onAdd={onAddMachine} />
          </MenuSubmenu>
        </div>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

/**
 * 「选其他文件夹…」: this computer's folder dialog, or the other machine's folder tree (woken first when asleep);
 * `open` makes the picked path a folder the agent can start in (its engine workspace there). Browsing mounts nothing.
 */
export function useComposerFolderBrowse(
  open: (machine: string | null, path: string) => Promise<Omit<ComposerFolder, 'deviceId'>>,
  onPicked: (folder: ComposerFolder) => void | Promise<void>,
) {
  const { translate } = useSessionMessages();
  const [browsing, setBrowsing] = useState(false);
  const [failed, setFailed] = useState(false);
  const selecting = useRef(false);
  const localDeviceId = useThisDeviceId();
  /** True when a folder was chosen and opened; false when the person cancelled or it failed. */
  const select = async (machine: string | null, selectedPath?: string): Promise<boolean> => {
    if (selecting.current || !localDeviceId) return false;
    selecting.current = true;
    setBrowsing(true);
    setFailed(false);
    try {
      if (machine && remoteHostsStore.connectionState(machine) === 'asleep' &&
        !await remoteHostsStore.wakeCloudComputer(machine)) throw new Error('Could not wake the selected computer');
      const path = selectedPath ?? (machine
        ? await remoteHostsStore.pickFolder(machine, '~')
        : await rpc.app.openSelectDirectoryDialog({ title: translate('groupAgent.otherFolder'), message: translate('groupAgent.chooseFolder') }));
      if (!path) return false;
      const folder = await open(machine, path);
      await onPicked({ ...folder, path, deviceId: machine ?? localDeviceId });
      return true;
    } catch (error) {
      log.warn('[composer] folder selection failed', { error });
      setFailed(true);
      return false;
    } finally {
      selecting.current = false;
      setBrowsing(false);
    }
  };
  const canBrowse = (machine: string | null) => machine ? canBrowseFolders(remoteHostsStore.connectionState(machine)) : Boolean(localDeviceId);
  return {
    browsing, failed, clearFailed: () => setFailed(false), canBrowse,
    browse: (machine: string | null) => select(machine),
    // A listed folder is opened the same way as a browsed path.
    pick: (folder: ComposerFolderPlace) => select(folder.deviceId === localDeviceId ? null : folder.deviceId, folder.path),
  };
}
