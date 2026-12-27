import { useMutation, useMutationState } from '@tanstack/react-query';
import { useReplicas, type Reading as ReplicaReading } from '@/lib/replica';
import { marketDeviceReading, readOnDevicesWith } from '../market-device-readings';
import { useEffect, useState } from 'react';
import { ChevronDown } from '@/lib/icons';
import type { RemoteHostDevice } from '@shared/remote-hosts';
import { remoteHostReachable } from '@shared/remote-hosts';
import { Button } from '@renderer/lib/ui/button';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@renderer/lib/ui/popover';
import { MenuSearch, searchableMenuClassName } from '@/components/ui/Menu';
import { menuShowsSearch } from '@gugu/session-ui/react/primitives';
import { CheckMenuFooter, CheckMenuRow } from '@renderer/lib/ui/check-menu';
import { cn } from '@renderer/utils/utils';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { toast } from '@renderer/lib/hooks/use-toast';
import { machineUnavailableReason, formatAgo, TOO_OLD_CODES } from '@renderer/features/remote-hosts/connection-status';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { machineLibraryHost, type LibraryHost } from '@renderer/features/library/library-host';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { useMarketDetailConfirming } from './market-detail-dialog';

type DeviceState<Plan> = { detail: string; hint?: string } & (
  | { state: 'available'; plan: Plan }
  | { state: 'current' | 'blocked' }
);

type PickerRow = {
  id: string;
  name: string;
  detail: string;
  hint?: string;
  state: DeviceState<unknown>['state'] | 'reading' | 'working';
  start?: () => void;
};

type Target = { device: RemoteHostDevice; host: LibraryHost };

/** The footer and about three rows: with less than this under the trigger the menu has no usable list there. */
const ROOM_BELOW = 170;

/** What the picker does to the chosen devices, as its button says it. */
const SUBMIT = {
  install: 'apps.installAction',
  connect: 'integrations.connect',
  add: 'apps.directory.add',
} as const;

export function useMarketDevicePicker<Reading, Plan>({
  itemKey, read, describe, install, refresh,
}: {
  itemKey: string;
  read: (target: Target) => Promise<Reading>;
  describe: (reading: Reading) => DeviceState<Plan>;
  install: (target: Target, plan: Plan) => Promise<boolean>;
  refresh?: (target: Target) => Promise<unknown>;
}) {
  const { translate } = useSessionMessages();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const devices = opened
    ? [...remoteHostsStore.hosts.values()]
      .map(({ device }) => device)
      .filter((device) => !device.isCurrentMachine && !device.cloudComputerHost)
      .sort((a, b) => a.label.localeCompare(b.label))
    : [];
  useEffect(() => remoteHostsStore.start(), []);
  const targets = devices.map((device) => {
    const host = machineLibraryHost({
      deviceId: device.id, deviceLabel: device.label, online: remoteHostReachable(device),
      hostKind: device.hostKind, lastSeenAt: device.lastSeenAt,
    });
    return { device, host };
  });
  const readKey = `desktop:${itemKey}`;
  readOnDevicesWith(readKey, (deviceId) => {
    const target = targets.find(({ device }) => device.id === deviceId);
    if (!target) throw new Error(`No device ${deviceId}`);
    return read(target);
  });
  // A device that cannot be reached is not asked (nothing would answer): its row says so instead.
  const asked = targets.filter(({ device }) => remoteHostReachable(device));
  const readings = useReplicas(marketDeviceReading, asked.map(({ device }) => [readKey, device.id] as [string, string]));
  const readingOf = (deviceId: string) => readings[asked.findIndex(({ device }) => device.id === deviceId)] as ReplicaReading<Reading>;
  const mutationKey = ['market-device-install', itemKey] as const;
  type Operation = { target: Target; plan: Plan };
  const running = useMutationState<string | undefined>({
    filters: { mutationKey, exact: true, status: 'pending' },
    select: (entry) => (entry.state.variables as Operation | undefined)?.target.device.id,
  });
  const { mutate } = useMutation({
    mutationKey,
    mutationFn: ({ target, plan }: Operation) => install(target, plan),
    onSuccess: async (ok, { target }) => {
      if (!ok) return;
      // What the reading is made of first (the device's installed list, say), then the reading.
      await refresh?.(target).catch((error: unknown) => log.warn('Marketplace device inventory refresh failed:', error));
      await marketDeviceReading.refresh(readKey, target.device.id);
    },
    onError: (error, { target }) => {
      log.error('Marketplace install on another computer failed:', { deviceId: target.device.id, error });
      toast({ title: translate('apps.installFailedOn', { machine: target.device.label }), tier: 'error' });
    },
  });

  const rows: PickerRow[] = targets.map((target) => {
    const { device } = target;
    const row = { id: device.id, name: device.label };
    if (running.includes(device.id)) return { ...row, state: 'working', detail: translate('apps.installing') };
    if (!remoteHostReachable(device)) {
      const connection = remoteHostsStore.connectionState(device.id);
      const offline = connection === 'offline' && device.signInExpiredAt === undefined;
      const ago = offline ? formatAgo(device.lastSeenAt, Date.now(), translate) : null;
      return {
        ...row,
        state: 'blocked',
        detail: connection === 'waking' ? translate('marketDetail.waking') : offline ? translate('marketDetail.offline')
          : machineUnavailableReason(connection, device.label, translate, undefined, device.signInExpiredAt),
        hint: ago ? translate('marketDetail.lastSeen', { ago }) : undefined,
      };
    }
    const reading = readingOf(device.id);
    if (reading.state === 'unknown') return { ...row, state: 'reading', detail: translate('apps.loading') };
    if (reading.state === 'error') {
      const outOfDate = TOO_OLD_CODES.has((reading.error as { code?: string }).code ?? '');
      return { ...row, state: 'blocked', detail: translate(outOfDate ? 'apps.tileNeedsApp' : 'marketDetail.deviceUnavailable') };
    }
    const entry = describe(reading.value);
    if (entry.state !== 'available') return { ...row, ...entry };
    return {
      ...row, state: entry.state, detail: entry.detail, hint: entry.hint,
      start: () => {
        if (!running.includes(device.id)) mutate({ target, plan: entry.plan });
      },
    };
  });

  return {
    open,
    onOpenChange(next: boolean) {
      setOpen(next);
      if (next) setOpened(true);
    },
    rows,
  };
}

export function MarketDevicePicker({ open, onOpenChange, rows, action = 'install', blockDismiss = false, size }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rows: readonly PickerRow[];
  action?: keyof typeof SUBMIT;
  blockDismiss?: boolean;
  /** The trigger's size: an App's page puts it in its row of large buttons. */
  size?: 'lg';
}) {
  const { translate } = useSessionMessages();
  const confirming = useMarketDetailConfirming();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [batch, setBatch] = useState<ReadonlySet<string>>(new Set());
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const searchable = menuShowsSearch(rows.length);
  const query = search.trim().toLocaleLowerCase();
  const matched = searchable && query ? rows.filter(({ name }) => name.toLocaleLowerCase().includes(query)) : rows;
  const selectedRows = rows.filter((row) => row.state === 'available' && selected.has(row.id));
  const toggle = (id: string, checked: boolean) => setSelected((previous) => {
    const next = new Set(previous);
    if (checked) next.add(id);
    else next.delete(id);
    return next;
  });
  const start = () => {
    setBatch((previous) => new Set([...previous, ...selectedRows.map(({ id }) => id)]));
    setSelected(new Set());
    for (const row of selectedRows) row.start?.();
  };
  const installing = rows.some((row) => row.state === 'working');
  const dialog = trigger?.closest('[role="dialog"]') ?? undefined;
  const cramped = !!trigger && !!dialog && dialog.getBoundingClientRect().bottom - trigger.getBoundingClientRect().bottom < ROOM_BELOW;

  return (
    <Popover open={open} onOpenChange={(next, event) => {
      if (!next && (confirming || blockDismiss)) {
        event.cancel();
        return;
      }
      onOpenChange(next);
    }}>
      <PopoverTrigger ref={setTrigger} render={<Button variant="outline" size={size} data-testid="market-detail-other-devices" />}>
        {translate('marketDetail.otherDevices')}
        <ChevronDown className={open ? 'rotate-180' : undefined} aria-hidden />
      </PopoverTrigger>
      {/* Under its trigger and inside the dialog it was opened from: where the room is short, the list scrolls. Only where
          not even a few rows fit below does it open above; it never covers the trigger. */}
      <PopoverContent align="start" menu collisionBoundary={dialog}
        collisionAvoidance={{ side: cramped ? 'flip' : 'none', align: 'shift', fallbackAxisSide: 'none' }}
        className={cn(searchableMenuClassName, 'w-[280px] max-w-[calc(100vw-2rem)] overflow-clip')} data-testid="market-detail-device-picker">
        <PopoverTitle className="sr-only">{translate('marketDetail.otherDevices')}</PopoverTitle>
        {searchable && (
          <MenuSearch className="static shrink-0" value={search} onChange={setSearch} placeholder={translate('marketDetail.searchDevices')}
            empty={matched.length === 0} noResults={translate('marketDetail.noMatchingDevices')} />
        )}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
          {matched.length > 0 && <ul>{matched.map((row) => (
            <li key={row.id} data-device-id={row.id} data-state={row.state}>
              <CheckMenuRow name={row.name} disabled={row.state !== 'available'}
                checked={row.state === 'current' || row.state === 'working' && batch.has(row.id) || selected.has(row.id)}
                onCheckedChange={(checked) => toggle(row.id, checked)}
                status={row.state === 'working' ? <LoadingIndicator size="inline" /> : row.detail && <span title={row.hint ?? row.detail}>{row.detail}</span>} />
            </li>
          ))}</ul>}
          {rows.length === 0 && <p className="px-3 py-2 text-[var(--menu-icon)]">{translate('marketDetail.noOtherDevices')}</p>}
        </div>
        <CheckMenuFooter summary={selectedRows.length > 0 ? translate('marketDetail.selectedDevices', { count: selectedRows.length })
          : installing ? <><LoadingIndicator size="inline" />{translate('apps.installing')}</>
          : translate('marketDetail.selectDevices')}>
          <Button size="sm" disabled={selectedRows.length === 0} onClick={start} data-testid="market-detail-install-selected">
            {translate(SUBMIT[action])}
          </Button>
        </CheckMenuFooter>
      </PopoverContent>
    </Popover>
  );
}
