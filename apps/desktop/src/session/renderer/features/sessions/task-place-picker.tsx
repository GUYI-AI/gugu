import { observer } from 'mobx-react-lite';
import { useState, useSyncExternalStore } from 'react';
import { Avatar } from '@/components/Avatar';
import { Check, ChevronDown, Folder } from '@/lib/icons';
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge';
import { messageForUser } from '@/lib/userFacingError';
import { basenameFromAnyPath, shortHome } from '@shared/path-name';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { toast } from '@renderer/lib/hooks/use-toast';
import { rpc } from '@renderer/lib/ipc';
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/lib/ui/popover';
import { SearchInput } from '@renderer/lib/ui/search-input';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { cn } from '@renderer/utils/utils';
import { sessionComposerTrayTriggerClassName } from './session-composer-styles';
import { placeAt, placeKey, recentPlaces, type TaskPlace } from './task-places';

type Translate = ReturnType<typeof useSessionMessages>['translate'];

export function machineLabel(machine: string | null, translate: Translate): string {
  return machine ? remoteHostsStore.device(machine)?.label ?? machine : translate('task.deviceLocal');
}

const AVATARS_SHOWN = 3;
const noBridge = () => () => {};

/** My agents working in a folder: up to three faces, then +N. */
function AgentFaces({ agentIds }: { agentIds: readonly string[] }) {
  const directory = readIdentityDirectoryBridge();
  const identities = useSyncExternalStore(directory?.subscribe ?? noBridge, () => directory?.getSnapshot() ?? null, () => null);
  const more = agentIds.length - AVATARS_SHOWN;
  return (
    <span className="flex shrink-0 items-center -space-x-1" data-testid="task-place-agents">
      {agentIds.slice(0, AVATARS_SHOWN).map((id) => (
        <Avatar key={id} seed={id} name={identities?.[id]?.display_name ?? ''} avatarUrl={identities?.[id]?.avatar} size="xs" isAgent still />
      ))}
      {more > 0 ? <small className="pl-1.5 text-foreground-passive">{`+${more}`}</small> : null}
    </span>
  );
}

/**
 * Where the new task starts: a device, then a folder there. One list, always the same height: the folders my agents use in
 * this group (a group only), then the folders my tasks ran in lately (none of the first again). The device filter starts
 * unselected (every machine's folders, each row tagged with its machine); a device chosen keeps only its folders. Search
 * only filters. Another folder is picked on the filtered device (none: this computer). Nothing chosen = that machine's task
 * workspace (the device picker beside it).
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
  const [open, setOpen] = useState(false);
  // undefined = no device chosen; null = this computer.
  const [device, setDevice] = useState<string | null | undefined>(undefined);
  const [query, setQuery] = useState('');
  const machines = [null, ...remoteHostsStore.pickableMachineIds()];
  const needle = query.trim().toLowerCase();
  const shown = (place: TaskPlace) => (device === undefined || place.machine === device)
    && (!needle || place.path.toLowerCase().includes(needle) || machineLabel(place.machine, translate).toLowerCase().includes(needle));
  const using = (inGroup ?? []).filter(shown);
  const recent = recentPlaces(new Set((inGroup ?? []).map(placeKey))).filter(shown);
  const choose = (place: TaskPlace) => {
    onChoose(place);
    setOpen(false);
  };
  const row = (place: TaskPlace) => (
    <button
      type="button"
      key={placeKey(place)}
      disabled={!place.projectId}
      onClick={() => choose(place)}
      title={place.path}
      data-testid="task-place"
      className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-row-hover disabled:opacity-50 disabled:hover:bg-transparent"
    >
      <Folder className="size-3.5 shrink-0" />
      <span className="min-w-0 shrink truncate">{basenameFromAnyPath(place.path) || place.path}</span>
      {device === undefined ? (
        <span className="shrink-0 rounded-sm bg-background-tertiary px-1 text-xs text-foreground-muted" data-testid="task-place-device">{machineLabel(place.machine, translate)}</span>
      ) : null}
      <small className="ml-auto min-w-0 flex-1 truncate pl-2 text-right text-foreground-passive">{shortHome(place.path)}</small>
      {place.agentIds?.length ? <AgentFaces agentIds={place.agentIds} /> : null}
      {chosen && placeKey(chosen) === placeKey(place) ? <Check className="size-3.5 shrink-0" /> : <span className="size-3.5 shrink-0" />}
    </button>
  );
  const section = (label: string, places: TaskPlace[]) => places.length > 0 ? (
    <div role="group" aria-label={label} className="flex flex-col">
      <div className="px-2 pt-2 pb-1 text-xs text-foreground-muted">{label}</div>
      {places.map(row)}
    </div>
  ) : null;
  const pickOther = async () => {
    const machine = device ?? null;
    const path = machine
      ? await (remoteHostsStore.connectionState(machine) === 'asleep' ? remoteHostsStore.wakeCloudComputer(machine) : Promise.resolve(true))
          .then((awake) => (awake ? remoteHostsStore.pickFolder(machine, '~') : null))
      : await rpc.app.openSelectDirectoryDialog({ title: translate('task.folderOther'), message: translate('task.folderOtherMessage') });
    if (path) choose(await placeAt(machine, path));
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={sessionComposerTrayTriggerClassName} data-testid="composer-folder-picker" title={chosen?.path}>
        <Folder className="size-3 shrink-0" />
        <span className="max-w-[240px] truncate">
          {chosen ? `${machineLabel(chosen.machine, translate)}: ${basenameFromAnyPath(chosen.path) || chosen.path}` : translate('task.folderNone')}
        </span>
        <ChevronDown className="size-3 shrink-0" />
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-96 gap-2 p-2" data-testid="task-place-picker">
        <div className="flex flex-wrap gap-1" role="group" aria-label={translate('task.folderDevice')}>
          {machines.map((machine) => (
            <button
              type="button"
              key={machine ?? 'local'}
              aria-pressed={device === machine}
              onClick={() => setDevice(device === machine ? undefined : machine)}
              data-testid="task-place-device-filter"
              className={cn('rounded-md px-2 py-0.5 text-xs hover:bg-row-hover', device === machine ? 'bg-row-selected text-foreground' : 'text-foreground-muted')}
            >
              {machineLabel(machine, translate)}
            </button>
          ))}
        </div>
        <SearchInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder={translate('task.folderSearch')} className="h-7" />
        <div className="h-64 overflow-y-auto" data-testid="task-place-list">
          {section(translate('task.folderInGroup'), using)}
          {section(translate('task.folderRecent'), recent)}
          {using.length === 0 && recent.length === 0 ? (
            <div className="px-2 py-6 text-center text-xs text-foreground-muted">{translate('task.folderEmpty')}</div>
          ) : null}
        </div>
        <button
          type="button"
          data-testid="task-place-pick"
          className="flex w-full items-center gap-2 rounded-md border-t border-border px-2 py-1.5 text-left hover:bg-row-hover"
          onClick={() => {
            void pickOther().catch((error: unknown) => {
              log.error('[tasks] choosing a folder for the new task failed', { machine: device ?? null, error });
              toast({ tier: 'error', title: translate('task.folderFailed'), description: messageForUser(error) });
            });
          }}
        >
          <Folder className="size-3.5 shrink-0" />
          <span className="truncate">{translate('task.folderPickOn', { machine: machineLabel(device ?? null, translate) })}</span>
        </button>
      </PopoverContent>
    </Popover>
  );
});
