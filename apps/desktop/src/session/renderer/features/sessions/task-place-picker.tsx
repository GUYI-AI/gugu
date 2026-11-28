import { observer } from 'mobx-react-lite';
import { Check, ChevronDown, Folder } from '@/lib/icons';
import { messageForUser } from '@/lib/userFacingError';
import { basenameFromAnyPath, shortHome } from '@shared/path-name';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { toast } from '@renderer/lib/hooks/use-toast';
import { rpc } from '@renderer/lib/ipc';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/lib/ui/dropdown-menu';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { sessionComposerTrayTriggerClassName } from './session-composer-styles';
import { placeAt, placeKey, recentPlaces, type TaskPlace } from './task-places';

type Translate = ReturnType<typeof useSessionMessages>['translate'];

export function machineLabel(machine: string | null, translate: Translate): string {
  return machine ? remoteHostsStore.device(machine)?.label ?? machine : translate('task.deviceLocal');
}

/**
 * Where the new task starts: a machine and a folder. Three sections — the folders my agents use in this group (a group
 * only), the folders my tasks ran in lately (by machine, none of the first again), and another folder on a machine.
 * Nothing chosen = that machine's task workspace (the device picker beside it).
 */
export const TaskPlacePicker = observer(function TaskPlacePicker({
  chosen,
  inGroup,
  onChoose,
}: {
  chosen: TaskPlace | undefined;
  /** The folders my agents use in this group; outside a group, none (and no such section). */
  inGroup: readonly TaskPlace[] | null;
  onChoose: (place: TaskPlace) => void;
}) {
  const { translate } = useSessionMessages();
  const recent = recentPlaces(new Set((inGroup ?? []).map(placeKey)));
  const machines = [null, ...remoteHostsStore.pickableMachineIds()];
  const item = (place: TaskPlace) => (
    <DropdownMenuItem key={placeKey(place)} disabled={!place.projectId} onClick={() => onChoose(place)} title={place.path} data-testid="task-place">
      <Folder className="size-3.5" />
      <span className="max-w-[60%] shrink-0 truncate">{basenameFromAnyPath(place.path) || place.path}</span>
      <small className="ml-auto min-w-0 flex-1 truncate pl-3 text-right text-foreground-passive">{`${machineLabel(place.machine, translate)}: ${shortHome(place.path)}`}</small>
      {chosen && placeKey(chosen) === placeKey(place) ? <Check className="size-3.5 shrink-0" /> : null}
    </DropdownMenuItem>
  );
  const pickOn = async (machine: string | null) => {
    const path = machine
      ? await (remoteHostsStore.connectionState(machine) === 'asleep' ? remoteHostsStore.wakeCloudComputer(machine) : Promise.resolve(true))
          .then((awake) => (awake ? remoteHostsStore.pickFolder(machine, '~') : null))
      : await rpc.app.openSelectDirectoryDialog({ title: translate('task.folderOther'), message: translate('task.folderOtherMessage') });
    if (path) onChoose(await placeAt(machine, path));
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={sessionComposerTrayTriggerClassName} data-testid="composer-folder-picker" title={chosen?.path}>
        <Folder className="size-3 shrink-0" />
        <span className="max-w-[240px] truncate">
          {chosen ? `${machineLabel(chosen.machine, translate)}: ${basenameFromAnyPath(chosen.path) || chosen.path}` : translate('task.folderNone')}
        </span>
        <ChevronDown className="size-3 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" className="min-w-72 p-1">
        {inGroup && inGroup.length > 0 ? (
          <>
            <DropdownMenuGroup label={translate('task.folderInGroup')}>{inGroup.map(item)}</DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {recent.length > 0 ? (
          <>
            <DropdownMenuGroup label={translate('task.folderRecent')}>{recent.map(item)}</DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuGroup label={translate('task.folderOther')}>
          {machines.map((machine) => (
            <DropdownMenuItem
              key={machine ?? 'local'}
              data-testid="task-place-pick"
              onClick={() => {
                void pickOn(machine).catch((error: unknown) => {
                  log.error('[tasks] choosing a folder for the new task failed', { machine, error });
                  toast({ tier: 'error', title: translate('task.folderFailed'), description: messageForUser(error) });
                });
              }}
            >
              <Folder className="size-3.5" />
              <span className="truncate">{translate('projects.picker.pickFolderOn', { machine: machineLabel(machine, translate) })}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
