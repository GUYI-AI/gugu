import { MachineConnectionNotice } from '@/components/connection/MachineConnectionNotice';
import { refreshFailure, useReplicas } from '@/lib/replica';
import { devicesModel } from '@/store/devicesCache';
import { automations as automationsModel } from '../automation-replicas';
import { deviceScopeNotice } from '@renderer/features/remote-hosts/device-scope-notice';
import { observer } from 'mobx-react-lite';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LibraryHostProvider, machineLibraryHost } from '@renderer/features/library/library-host';
import { automationsDeviceStore, deviceScopeTrayDevices, LOCAL_DEVICE_SCOPE } from '@renderer/features/remote-hosts/device-scope-store';
import { DeviceScopePicker, MACHINE_LIST_PENDING, useSelectedRemoteDevice } from '@renderer/features/remote-hosts/device-scope-picker';
import { MachinePicker } from '@renderer/features/remote-hosts/machine-picker';
import { machineAcceptsWork, orderMachines } from '@renderer/features/remote-hosts/machine-choice';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { hostAcceptsWork } from '@shared/remote-hosts';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { useParams } from '@renderer/lib/layout/navigation-provider';
import { Drawer, DrawerContent } from '@renderer/lib/ui/drawer';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { RemoteHostDevice } from '@/session/shared/remote-hosts';
import { AutomationsHostProvider, createMachineAutomationsHost, LOCAL_AUTOMATIONS_HOST } from '../automations-host';
import type { BuiltinAutomationTemplate } from '../automation-template';
import { buildBuiltinAutomationCatalog } from '../builtin-catalog';
import { AutomationDeviceGroup } from './AutomationDeviceGroup';
import { AutomationsHeader } from './AutomationsHeader';
import { AutomationTemplatesEmptyState } from './AutomationTemplatesEmptyState';
import { CreateAutomationView } from './CreateAutomationView';

function DeviceAutomationProviders({ device, children }: { device: RemoteHostDevice | null; children: ReactNode }) {
  const remote = device ? {
    deviceId: device.id,
    deviceLabel: device.label,
    online: device.isOnline,
    lastSeenAt: device.lastSeenAt,
    hostKind: device.hostKind,
  } : null;
  return (
    <AutomationsHostProvider value={remote ? createMachineAutomationsHost(remote) : LOCAL_AUTOMATIONS_HOST}>
      <LibraryHostProvider value={machineLibraryHost(remote)}>{children}</LibraryHostProvider>
    </AutomationsHostProvider>
  );
}

export const AutomationsView = observer(function AutomationsView() {
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { translate, locale } = useSessionMessages();
  const { setParams } = useParams('automations');
  const [search, setSearch] = useState('');
  const [creation, setCreation] = useState<{ deviceId: string; template?: BuiltinAutomationTemplate } | null>(null);
  const templates = useMemo(() => buildBuiltinAutomationCatalog(translate), [translate]);

  useEffect(() => remoteHostsStore.start(), []);
  useCommandProvider({
    scopeId: 'session-sub',
    isActive: (element) => !!element && !!rootRef.current?.contains(element),
    getCommands: () => [{ id: 'app.find', execute: () => searchRef.current?.focus() }],
  });

  const machines = orderMachines(deviceScopeTrayDevices(
    translate('session.deviceLocal'),
    [...remoteHostsStore.hosts.values()].map(({ device }) => ({
      device,
      connection: remoteHostsStore.connectionState(device.id),
    }))
  ), locale);
  // 进来只看一台(默认本机),别的机器在分组标题的选择器里切过去;没选中的机器不读、也不报它离线。
  const picked = useSelectedRemoteDevice(automationsDeviceStore);
  // Another machine is chosen and the machine list is not read yet: its automations are not shown or created as this computer's.
  const pending = picked === MACHINE_LIST_PENDING;
  const selectedRemote = pending ? null : picked;
  const machine = machines.find(({ id }) => id === (selectedRemote?.deviceId ?? LOCAL_DEVICE_SCOPE)) ?? machines.find(({ isLocal }) => isLocal)!;
  const readable = !machine.isLocal && machine.isOnline && !machine.cloudComputer;
  const [reading] = useReplicas(automationsModel, readable ? [[machine.id] as [string]] : []);
  const machineIssues = machine.isLocal || machine.cloudComputer === 'asleep' || machine.cloudComputer === 'waking' ? [] : (() => {
    const current = reading ?? automationsModel.peek(machine.id);
    const cached = current.state === 'value';
    const notice = deviceScopeNotice({
      remote: { deviceId: machine.id, deviceLabel: machine.label, online: machine.isOnline },
      error: refreshFailure(current), hasData: cached, cloud: remoteHostsStore.cloudScope(machine.id),
    }, translate);
    if (!notice) return [];
    return [{ id: machine.id, name: machine.label, offline: remoteHostsStore.connectionState(machine.id) === 'offline', cached,
      detail: notice.kind === 'waking' || notice.kind === 'server-too-old' ? notice.text : undefined }];
  })();
  async function retryMachineLists(ids: readonly string[]) {
    await devicesModel.refresh();
    const snapshot = devicesModel.peek();
    const connected = new Set(snapshot.state === 'value' && !snapshot.error
      ? snapshot.value.filter(device => device.is_online).map(device => device.device_id)
      : readable ? [machine.id] : []);
    const results = await Promise.all(ids.map(async id => {
      if (!connected.has(id)) return false;
      await automationsModel.refresh(id);
      return !refreshFailure(automationsModel.peek(id));
    }));
    return results.every(Boolean);
  }

  const target = machines.find((machine) => machine.id === creation?.deviceId);
  const targetDevice = target && !target.isLocal ? remoteHostsStore.device(target.id) : null;

  function openCreateDrawer(template?: BuiltinAutomationTemplate) {
    if (pending) return;
    setParams({ automationId: undefined, automationDeviceId: undefined });
    setCreation({ deviceId: machine.id, template });
  }

  function closeCreateDrawer() {
    setCreation(null);
  }

  return (
    <div ref={rootRef} className="flex h-full flex-col overflow-hidden bg-background text-foreground">
      <div className="h-6 shrink-0 [-webkit-app-region:drag]" />
      <div className="mx-auto grid min-h-0 w-full max-w-4xl flex-1 grid-cols-1 gap-8">
        <div className="relative min-h-0 w-full min-w-0 overflow-y-auto px-8">
          <div className="@container w-full py-6">
            <AutomationsHeader searchInputRef={searchRef} search={search} onSearchChange={setSearch} onNewAutomation={() => openCreateDrawer()} />
            <div className="mt-4 space-y-3">
              <MachineConnectionNotice content="automations" issues={machineIssues} onRetry={retryMachineLists} />
              {!pending && <DeviceAutomationProviders key={machine.id} device={selectedRemote?.device ?? null}>
                <AutomationDeviceGroup
                  picker={<DeviceScopePicker store={automationsDeviceStore} />}
                  search={search}
                  emptyState={<AutomationTemplatesEmptyState templates={templates} onSelectTemplate={openCreateDrawer} />}
                />
              </DeviceAutomationProviders>}
            </div>
          </div>
        </div>
      </div>
      <Drawer open={creation !== null} onOpenChange={(open) => { if (!open) closeCreateDrawer(); }}>
        <DrawerContent>
          {creation && (
            <DeviceAutomationProviders key={creation.deviceId} device={targetDevice}>
              <CreateAutomationView
                readOnly={!target || !machineAcceptsWork(target) || (!target.isLocal && !hostAcceptsWork(targetDevice))}
                onClose={closeCreateDrawer}
                onSaved={() => setCreation((current) => current === creation ? null : current)}
                initialTemplate={creation.template}
                devicePicker={machines.length > 1 || !target ? (
                  <MachinePicker
                    machines={machines}
                    selectedId={creation.deviceId}
                    onSelect={(deviceId) => setCreation({ ...creation, deviceId })}
                    testId="automation-create-machine-picker"
                  />
                ) : null}
              />
            </DeviceAutomationProviders>
          )}
        </DrawerContent>
      </Drawer>
    </div>
  );
});
