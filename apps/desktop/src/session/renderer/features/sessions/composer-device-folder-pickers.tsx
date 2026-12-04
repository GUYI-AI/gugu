import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { ChevronDown, Folder, Monitor, Plus, X } from '@/lib/icons';
import { cn } from '@/lib/cn';
import { DropdownMenu, MenuItem, MenuSearch, MenuSeparator } from '@/components/ui/Menu';
import { rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { useThisDeviceId } from '@/store/thisDevice';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { sameFolder } from './agent-folder-default';
import { sessionComposerTrayTriggerClassName } from './session-composer-styles';
import { basenameFromAnyPath } from '@shared/path-name';

/**
 * The two pickers above an agent-creation composer: which computer the agent works on, then which folder on it
 * (11-30 design「选文件夹：电脑和文件夹是两个选择」). The group's Create Agent page and the New Agent page render these
 * same two; each page owns where its folder list comes from and what picking one means.
 */
/** A folder on one of my computers, by its path (a group's mount, the remembered one, a browsed one). */
export type ComposerFolderPlace = { deviceId: string; path: string };
/** The place resolved to the engine's workspace there (`openFolderProject`): what an agent is created in. */
export type ComposerFolder = ComposerFolderPlace & { projectId: string; workspaceId: string };

const folderName = (path: string) => basenameFromAnyPath(path) || path;

const selectedMenuRow = 'aria-checked:bg-(--em-surface-base-hover)';
const pickerTrigger = cn(sessionComposerTrayTriggerClassName,
  'hover:bg-[color-mix(in_srgb,var(--em-foreground)_5%,transparent)] active:bg-transparent data-popup-open:bg-transparent');

/** The computers this account can create an agent on: this one first, then the pickable machines. */
export function composerDeviceIds(localDeviceId: string | null): (string | null)[] {
  return [localDeviceId, ...remoteHostsStore.pickableMachineIds()];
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
  const { translate } = useSessionMessages();
  const labelOf = useComposerDeviceLabel();
  const localDeviceId = useThisDeviceId();
  const ids = composerDeviceIds(localDeviceId);
  // Every device on the account is listed; one that is not online right now reads dimmed and says so.
  const offline = (id: string | null) => Boolean(id && id !== localDeviceId && remoteHostsStore.device(id)?.isOnline === false);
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
      <DropdownMenu.Content side="top" align="start" className="w-60 max-w-[calc(100vw-2rem)]">
        <div className="px-3 pb-1 pt-2 text-[length:var(--font-caption)] text-(--em-foreground-muted)">{translate('groupAgent.chooseDevice')}</div>
        {ids.map((id) => (
          <MenuItem
            key={id ?? 'local'}
            className={`${selectedMenuRow}${offline(id) ? ' text-(--em-foreground-muted)' : ''}`}
            icon={<Monitor size={14} />}
            shortcut={id === localDeviceId ? translate('groupAgent.thisComputer') : offline(id) ? translate('session.deviceOffline') : undefined}
            checked={id === deviceId}
            onClick={() => { if (id !== deviceId) onPick(id); }}
          >
            {labelOf(id)}
          </MenuItem>
        ))}
        {/* 「添加新设备…」: Settings → Devices, straight to the add step. Hidden where this build cannot add one. */}
        {remoteHostsStore.canAddMachine ? (
          <>
            <MenuSeparator />
            <MenuItem icon={<Plus size={14} />} data-testid="machine-picker-add" onClick={() => { addingFrom.current = new Set(ids); remoteHostsStore.openAddMachine(); }}>{translate('session.deviceAdd')}</MenuItem>
          </>
        ) : null}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
});

export function ComposerFolderPicker({ deviceId, folders, choice, lastUsed, lastUsedLabel, required = false, available, onPick, onBrowse, canBrowse, disabled }: {
  deviceId: string | null;
  /** The folders on the chosen computer. */
  folders: readonly ComposerFolderPlace[];
  choice: ComposerFolderPlace | null | undefined;
  /** The remembered folder's path, marked with `lastUsedLabel` (the caller puts it first). */
  lastUsed?: ComposerFolderPlace;
  required?: boolean;
  available?: (folder: ComposerFolderPlace) => boolean;
  lastUsedLabel?: string;
  onPick: (folder: ComposerFolderPlace | null) => void;
  onBrowse: () => void;
  canBrowse: boolean;
  disabled?: boolean;
}) {
  const { translate } = useSessionMessages();
  const labelOf = useComposerDeviceLabel();
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const localDeviceId = useThisDeviceId();
  const remote = deviceId && deviceId !== localDeviceId;
  const visible = folders.filter((folder) => !query || folder.path.toLowerCase().includes(query));
  return (
    <DropdownMenu.Root onOpenChange={(open) => { if (!open) setSearch(''); }}>
      <DropdownMenu.Trigger
        className={`${pickerTrigger}${choice ? ' text-(--em-foreground)' : ''}`}
        data-testid="group-agent-folder-trigger"
        aria-label={translate('groupAgent.chooseFolder')}
        title={choice?.path}
        disabled={disabled}
      >
        <Folder className="size-3 shrink-0" aria-hidden />
        <span className="truncate">{choice ? folderName(choice.path) : translate(required ? 'groupAgent.chooseFolder' : 'groupAgent.noFolder')}</span>
        <ChevronDown className="size-3 shrink-0" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="top" align="start" className={cn("max-w-[calc(100vw-2rem)]", required ? "w-80" : "w-[300px]")}>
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
            className={cn(selectedMenuRow, required && 'items-start [&>svg]:mt-0.5')}
            icon={<Folder size={14} className={required ? 'mt-0.5' : undefined} />}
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
        {!required && <MenuItem className={selectedMenuRow} icon={<X size={14} />} checked={!choice} onClick={() => onPick(null)}>{translate('groupAgent.noFolder')}</MenuItem>}
        <MenuItem icon={<Plus size={14} />} onClick={onBrowse} disabled={!canBrowse}>{translate('groupAgent.otherFolder')}</MenuItem>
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
  onPicked: (folder: ComposerFolder) => void,
) {
  const { translate } = useSessionMessages();
  const [browsing, setBrowsing] = useState(false);
  const [failed, setFailed] = useState(false);
  const selecting = useRef(false);
  const localDeviceId = useThisDeviceId();
  const select = async (machine: string | null, selectedPath?: string) => {
    if (selecting.current || !localDeviceId) return;
    selecting.current = true;
    setBrowsing(true);
    setFailed(false);
    try {
      if (machine && remoteHostsStore.connectionState(machine) === 'asleep' &&
        !await remoteHostsStore.wakeCloudComputer(machine)) throw new Error('Could not wake the selected computer');
      const path = selectedPath ?? (machine
        ? await remoteHostsStore.pickFolder(machine, '~')
        : await rpc.app.openSelectDirectoryDialog({ title: translate('groupAgent.otherFolder'), message: translate('groupAgent.chooseFolder') }));
      if (!path) return;
      const folder = await open(machine, path);
      onPicked({ ...folder, path, deviceId: machine ?? localDeviceId });
    } catch (error) {
      log.warn('[composer] folder selection failed', { error });
      setFailed(true);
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
