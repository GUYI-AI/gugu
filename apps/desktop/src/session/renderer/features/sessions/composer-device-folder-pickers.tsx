import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { ChevronDown, Folder, Monitor, Plus } from '@/lib/icons';
import { cn } from '@/lib/cn';
import { DropdownMenu, MenuItem, MenuSearch, MenuSeparator, MenuSubmenu, SEARCHABLE_MENU_MAX_HEIGHT, useMenuSearch } from '@/components/ui/Menu';
import { menuGroupLabel } from '@gugu/session-ui/styles/recipes/menu';
import { rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { useThisDeviceId } from '@/store/thisDevice';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { sameFolder } from './agent-folder-default';
import { sessionComposerTrayTriggerClassName } from './session-composer-styles';
import { basenameFromAnyPath } from '@shared/path-name';

/**
 * The pickers above an agent-creation composer: which computer the agent works on, then which folder on it
 * (11-30 design「选文件夹：电脑和文件夹是两个选择」). The New Agent page renders both; in a group the folder menu alone
 * says both, each folder with its computer under it (owner 12-03). Each page owns where its folder list comes from and
 * what picking one means.
 */
/** A folder on one of my computers, by its path (a group's mount, the remembered one, a browsed one). */
export type ComposerFolderPlace = { deviceId: string; path: string };
/** The place resolved to the engine's workspace there (`openFolderProject`): what an agent is created in. */
export type ComposerFolder = ComposerFolderPlace & { projectId: string; workspaceId: string };

const folderName = (path: string) => basenameFromAnyPath(path) || path;

const pickerTrigger = cn(sessionComposerTrayTriggerClassName,
  'hover:bg-[color-mix(in_srgb,var(--em-foreground)_5%,transparent)] active:bg-transparent data-popup-open:bg-transparent');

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

export const ComposerDevicePicker = observer(function ComposerDevicePicker({ deviceId, onPick, disabled }: {
  deviceId: string | null;
  onPick: (deviceId: string | null) => void;
  disabled?: boolean;
}) {
  const { translate, locale } = useSessionMessages();
  const labelOf = useComposerDeviceLabel();
  const ids = composerDeviceIds(useThisDeviceId(), locale);
  // 「添加新设备…」 from this menu: the computers listed when it was pressed. The first one that appears after that is the
  // one just added, and it is picked. A computer added anywhere else leaves the person's choice alone.
  const addingFrom = useRef<ReadonlySet<string | null> | null>(null);
  const idsKey = ids.join('\u0000');
  useEffect(() => {
    const before = addingFrom.current;
    const added = before ? ids.find((id) => id !== null && !before.has(id)) : undefined;
    if (added === undefined) return;
    addingFrom.current = null;
    onPick(added);
  }, [idsKey]);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className={`${pickerTrigger} max-w-[45%]`}
        data-testid="group-agent-device-trigger"
        aria-label={translate('groupAgent.chooseDevice')}
        disabled={disabled}
      >
        <Monitor className="size-3 shrink-0" aria-hidden />
        <span className="truncate">{labelOf(deviceId)}</span>
        <ChevronDown className="size-3 shrink-0" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="top" align="start" className="w-60 max-w-[calc(100vw-2rem)]" style={{ maxHeight: SEARCHABLE_MENU_MAX_HEIGHT }}>
        <div className={menuGroupLabel}>{translate('groupAgent.chooseDevice')}</div>
        <ComposerMachineRows ids={ids} picked={deviceId} onPick={(id) => { if (id !== deviceId) onPick(id); }} onAdd={() => { addingFrom.current = new Set(ids); }} />
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
});

/**
 * My computers as menu rows, this one first: every device on the account is listed, and one that is not online right now
 * reads dimmed and says so. Then 「添加新设备…」 (Settings → Devices, straight to the add step), hidden where this build
 * cannot add one.
 */
const ComposerMachineRows = observer(function ComposerMachineRows({ ids, picked, unavailable, onPick, onAdd }: {
  ids: readonly (string | null)[];
  /** The computer chosen, checked; none = the rows are actions, not a choice. */
  picked?: string | null;
  unavailable?: (id: string | null) => boolean;
  onPick: (id: string | null) => void;
  onAdd?: () => void;
}) {
  const { translate } = useSessionMessages();
  const labelOf = useComposerDeviceLabel();
  const localDeviceId = useThisDeviceId();
  const offline = (id: string | null) => Boolean(id && id !== localDeviceId && remoteHostsStore.device(id)?.isOnline === false);
  const { search, shown } = useMenuSearch(ids, labelOf);
  return (
    <>
      {search ? <MenuSearch {...search} /> : null}
      {shown.map((id) => (
        <MenuItem
          key={id ?? 'local'}
          className={offline(id) ? 'text-(--em-foreground-muted)' : undefined}
          icon={<Monitor size={14} />}
          shortcut={offline(id) ? translate('session.deviceOffline') : undefined}
          checked={picked === undefined ? undefined : id === picked}
          disabled={unavailable?.(id)}
          onClick={() => onPick(id)}
        >
          {labelOf(id)}
        </MenuItem>
      ))}
      {remoteHostsStore.canAddMachine ? (
        <>
          <MenuSeparator />
          <MenuItem icon={<Plus size={14} />} data-testid="machine-picker-add" onClick={() => { onAdd?.(); remoteHostsStore.openAddMachine(); }}>{translate('session.deviceAdd')}</MenuItem>
        </>
      ) : null}
    </>
  );
});

export function ComposerFolderPicker({ deviceId, folders, choice, lastUsed, lastUsedLabel, required = false, available, onPick, onBrowse, canBrowse, disabled, open, onOpenChange }: {
  deviceId: string | null;
  /** The folders on the chosen computer. */
  folders: readonly ComposerFolderPlace[];
  choice: ComposerFolderPlace | null | undefined;
  /** The remembered folder's path, marked with `lastUsedLabel` (the caller puts it first). */
  lastUsed?: ComposerFolderPlace;
  required?: boolean;
  available?: (folder: ComposerFolderPlace) => boolean;
  lastUsedLabel?: string;
  onPick: (folder: ComposerFolderPlace) => void;
  /** 「选其他文件夹…」 on that computer (null = this one). */
  onBrowse: (machine: string | null) => void;
  canBrowse: (machine: string | null) => boolean;
  disabled?: boolean;
  /** Opened by the caller too (a send with no folder asks here); omitted, the menu keeps its own open state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { translate, locale } = useSessionMessages();
  const labelOf = useComposerDeviceLabel();
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const localDeviceId = useThisDeviceId();
  const machineOf = (id: string | null) => (id && id !== localDeviceId ? id : null);
  const remote = machineOf(deviceId);
  const visible = folders.filter((folder) => !query || folder.path.toLowerCase().includes(query));
  return (
    <DropdownMenu.Root open={open} onOpenChange={(next) => { if (!next) setSearch(''); onOpenChange?.(next); }}>
      <DropdownMenu.Trigger
        className={`${pickerTrigger}${choice ? ' text-(--em-foreground)' : ''}`}
        data-testid="group-agent-folder-trigger"
        aria-label={translate('groupAgent.chooseFolder')}
        title={choice?.path}
        disabled={disabled}
      >
        <Folder className="size-3 shrink-0" aria-hidden />
        <span className="truncate">{choice ? (required ? `${labelOf(choice.deviceId)} · ${folderName(choice.path)}` : folderName(choice.path)) : translate('groupAgent.chooseFolder')}</span>
        <ChevronDown className="size-3 shrink-0" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="top" align="start" className={cn("max-w-[calc(100vw-2rem)]", required ? "w-80" : "w-[300px]")} style={{ maxHeight: SEARCHABLE_MENU_MAX_HEIGHT }}>
        <MenuSearch
          value={search}
          onChange={setSearch}
          placeholder={required ? translate('groupAgent.chooseFolder') : remote
            ? translate('groupAgent.searchDeviceFolders', { device: labelOf(deviceId) })
            : translate('groupAgent.searchLocalFolders')}
          empty={Boolean(query) && visible.length === 0}
          noResults={translate('groupAgent.noFoldersMatch')}
        />
        {visible.map((folder) => (
          <MenuItem
            key={JSON.stringify([folder.deviceId, folder.path])}
            className={cn(required && 'items-start [&>svg]:h-5')}
            icon={<Folder size={14} />}
            title={folder.path}
            checked={sameFolder(choice, folder)}
            disabled={required && available && !available(folder)}
            onClick={() => onPick(folder)}
          >
            {required ? (
              <>
                <span className="block whitespace-normal wrap-anywhere">{folderName(folder.path)}</span>
                <span className="block whitespace-normal wrap-anywhere text-[length:var(--font-caption)] text-(--em-foreground-muted)">
                  {labelOf(folder.deviceId)}
                  {sameFolder(lastUsed, folder) && lastUsedLabel ? <> · {lastUsedLabel}</> : null}
                </span>
              </>
            ) : (
              <span className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 truncate">{folderName(folder.path)}</span>
                {sameFolder(lastUsed, folder) && lastUsedLabel
                  ? <span className="ms-auto shrink-0 text-[length:var(--font-caption)] text-(--em-foreground-muted)">{lastUsedLabel}</span> : null}
              </span>
            )}
          </MenuItem>
        ))}
        <MenuSeparator />
        {required ? (
          // In a group the folder says its computer, so there is no computer picker beside it: another folder is browsed
          // on the computer picked here, and a computer is added here too (owner 12-03, one menu).
          <MenuSubmenu icon={<Plus size={14} />} label={translate('groupAgent.otherFolder')} data-testid="group-agent-other-folder">
            <ComposerMachineRows ids={composerDeviceIds(localDeviceId, locale)} unavailable={(id) => !canBrowse(machineOf(id))} onPick={(id) => onBrowse(machineOf(id))} />
          </MenuSubmenu>
        ) : <MenuItem icon={<Plus size={14} />} onClick={() => onBrowse(remote)} disabled={!canBrowse(remote)}>{translate('groupAgent.otherFolder')}</MenuItem>}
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
  const canBrowse = (machine: string | null) => machine
    ? ['connected', 'asleep'].includes(remoteHostsStore.connectionState(machine) ?? '')
    : Boolean(localDeviceId);
  return {
    browsing, failed, clearFailed: () => setFailed(false), canBrowse,
    browse: (machine: string | null) => select(machine),
    // A listed folder is opened the same way as a browsed path.
    pick: (folder: ComposerFolderPlace) => select(folder.deviceId === localDeviceId ? null : folder.deviceId, folder.path),
  };
}
