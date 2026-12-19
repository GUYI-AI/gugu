import { MachineConnectionNotice } from '@/components/connection/MachineConnectionNotice';
import { devicesModel } from '@/store/devicesCache';
// #6264 分机器的模块(资源库、已安排、设置里的通用 / 仓库 / 存储)那一个机器选择器,以及那台机器此刻给不出东西时的那一句话。
//
// 选择器就是全 app 共用的那一个(`MachinePicker`,页标题尺寸):本机在前、在线的、离线的(淡着、写「离线 · X 前」)。
// 一个模块**一个**选择,挂在模块层(`DeviceScopeProvider`),模块里每一页的标题右边画同一个选择器
// (`PageHeader` 读它);❌ 挂在左栏列头下、搜索框旁、设置行里,❌ 按页各选各的。
import { metadataSeparator } from '@/i18n/format'
import { observer } from 'mobx-react-lite';
import { createContext, useContext, useEffect, useMemo, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatRelativeTime } from '@/i18n/format';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { PageScopeProvider, type PageScope } from '@renderer/lib/components/page-header';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { RemoteHostDevice } from '@/session/shared/remote-hosts';
import { ConnectionStatus } from '@/components/connection/ConnectionStatus';
import type { DeviceScopeNotice } from './device-scope-notice';
import { headerConnectionState, headerConnectionWord } from './header-connection-state';
import { LOCAL_DEVICE_SCOPE, deviceScopeTrayDevices, type DeviceScopeStore, type MachineRoster } from './device-scope-store';
import { MachinePicker } from './machine-picker';
import { useWakeCloudOnce } from './use-wake-cloud-once';

type SelectedRemoteDevice = {
  deviceId: string;
  device: RemoteHostDevice;
};

/** The machine list the module pickers read (remoteHostsStore). Observable: read it in an observer or a reaction. */
export const machineRoster: MachineRoster = {
  get read() { return remoteHostsStore.hasReadDevices; },
  has: (deviceId) => remoteHostsStore.hosts.has(deviceId),
};

/** Another machine is chosen and the machine list is not read yet: which machine the module is on is not known, nothing acts. */
export const MACHINE_LIST_PENDING = 'pending' as const;

/** 这个模块此刻看的是哪台别的机器;本机(或选的那台不在名下)= null;列表还没读到 = MACHINE_LIST_PENDING。observer 里调。 */
export function useSelectedRemoteDevice(store: DeviceScopeStore): SelectedRemoteDevice | null | typeof MACHINE_LIST_PENDING {
  useEffect(() => remoteHostsStore.start(), []);
  const deviceId = store.effective(machineRoster);
  const device = deviceId === null || deviceId === LOCAL_DEVICE_SCOPE ? null : remoteHostsStore.device(deviceId);
  // #7199 模块顶上选了一台睡着的云电脑 = 要看它、在它上面做事:叫醒它(每次选中一次),醒了页面自己读出来。
  useWakeCloudOnce(device ? deviceId : null, device ? (device.cloudComputer === 'asleep' ? 'asleep' : 'other') : null);
  if (deviceId === null) return MACHINE_LIST_PENDING;
  return device ? { deviceId, device } : null;
}

export const DeviceScopePicker = observer(function DeviceScopePicker({
  store,
  variant = 'inline',
  popup,
}: {
  store: DeviceScopeStore;
  /** sidebar = 资源库左栏列头下那一格(TeamSwitcher 形)。 */
  variant?: 'inline' | 'sidebar';
  popup?: ComponentProps<typeof MachinePicker>['popup'];
}) {
  const { translate } = useSessionMessages();
  useEffect(() => remoteHostsStore.start(), []);
  const machines = deviceScopeTrayDevices(
    translate('session.deviceLocal'),
    [...remoteHostsStore.hosts.values()].map(({ device }) => ({
      device,
      connection: remoteHostsStore.connectionState(device.id),
    }))
  );
  return (
    <MachinePicker
      machines={machines}
      // List not read yet: the chosen machine stays shown as chosen, ❌ this computer.
      selectedId={store.effective(machineRoster) ?? store.selected}
      onSelect={(deviceId) => store.select(deviceId)}
      onAddMachine={remoteHostsStore.canAddMachine ? () => remoteHostsStore.openAddMachine() : undefined}
      offlineSelectable
      // Every place this picker is used shows DeviceScopeStatus in the same heading (module title, library sub-page
      // title, settings group title).
      stateInHeading
      variant={variant}
      popup={popup}
    />
  );
});

/**
 * The selected machine's connection state, inline in the heading that scopes the page to it. This computer = nothing.
 * `withName` when the heading does not already show the machine (the library's picker lives in its left column).
 */
export const DeviceScopeStatus = observer(function DeviceScopeStatus({
  store,
  withName = false,
}: {
  store: DeviceScopeStore;
  withName?: boolean;
}) {
  const deviceId = store.effective(machineRoster);
  const device = deviceId === null || deviceId === LOCAL_DEVICE_SCOPE ? null : remoteHostsStore.device(deviceId);
  const connection = device ? remoteHostsStore.connectionState(device.id) : null;
  const state = headerConnectionState(connection);
  const { t } = useTranslation('common');
  const { translate } = useSessionMessages();
  if (!device || !state) return null;
  // A page of this module shows the machine's last copy read-only (its own line is gone, #2301 Q5): say so after the
  // state. `detail` replaces the last-seen time, so it carries both.
  const cached = state !== 'online' && store.cachedViews > 0;
  const seen = state === 'device_offline' && device.lastSeenAt ? t('connection.lastSeen', { time: formatRelativeTime(device.lastSeenAt) }) : null;
  const detail = cached ? [seen, translate('deviceScope.readOnlyCache')].filter(Boolean).join(metadataSeparator()) : null;
  return (
    <ConnectionStatus
      state={state}
      word={headerConnectionWord(connection, translate)}
      lastSeenAt={device.lastSeenAt}
      subject={withName ? device.label : null}
      detail={detail}
      testId="device-scope-status"
    />
  );
});

/**
 * 模块层挂这一份机器选择器。
 * `inTitle`(缺省)= 选择器画在页标题右边(已安排:整个模块就一页);
 * 资源库、设置不画在子页上 —— owner:「设备是资源库级别的」「资源库改了,你设置页也改啊」,选择器在左栏列头下只有一个。
 */
export const DeviceScopeProvider = observer(function DeviceScopeProvider({
  store,
  inTitle = true,
  children,
}: {
  store: DeviceScopeStore;
  inTitle?: boolean;
  children: ReactNode;
}) {
  useSelectedRemoteDevice(store);
  const scope = useMemo<PageScope>(
    () => ({
      control: inTitle ? <DeviceScopePicker store={store} /> : null,
      status: <DeviceScopeStatus store={store} withName={!inTitle} />,
    }),
    [store, inTitle]
  );
  return (
    <DeviceScopeStoreContext.Provider value={store}>
      <PageScopeProvider value={scope}>{children}</PageScopeProvider>
    </DeviceScopeStoreContext.Provider>
  );
});

/** The module's scope store, for a notice line under its heading (DeviceScopeProvider). */
const DeviceScopeStoreContext = createContext<DeviceScopeStore | null>(null);

/** 那一句话;能重试的,「再试一次」是句子里的一段强调色文字,❌ 底下另摆一颗按钮。 */
export function DeviceScopeNoticeLine({
  notice,
  onRetry,
  store: explicitStore,
  noHeading = false,
}: {
  notice: DeviceScopeNotice;
  onRetry?: () => void | Promise<boolean | void>;
  /** The scope whose heading shows the machine's state; default: the enclosing DeviceScopeProvider's. */
  store?: DeviceScopeStore;
  /** This screen has no scope heading (an App's product page): the line says it all, as before. */
  noHeading?: boolean;
}) {
  const { translate } = useSessionMessages();
  const contextStore = useContext(DeviceScopeStoreContext);
  const store = explicitStore ?? contextStore;
  // #2301 Q5: offline / waking is already said by the heading's state; this page only tells it that it is showing the
  // last copy (「只读缓存」 there). Without a heading in reach the line stays, ❌ the fact goes unsaid.
  const inHeading = !notice.device && notice.inHeading && store !== null && !noHeading;
  const cached = inHeading && notice.readOnly && notice.cached;
  useEffect(() => (cached ? store.holdCachedView() : undefined), [cached, store]);
  if (notice.device) {
    const { id, name } = notice.device;
    return <MachineConnectionNotice content="settings" issues={[{ id, name, offline: notice.kind === 'offline', cached: notice.cached }]}
      onRetry={async () => {
        if (notice.kind === 'offline') {
          await devicesModel.refresh();
          const current = devicesModel.peek();
          if (current.state !== 'value' || current.error || !current.value.some(row => row.device_id === id && row.is_online)) return false;
        }
        return await onRetry?.();
      }} />;
  }
  if (inHeading) return null;
  return (
    <p className="m-0 px-3 pt-6 pb-2 text-sm text-foreground-muted" data-testid="device-scope-notice" data-kind={notice.kind}>
      {notice.text}
      {notice.retry && onRetry ? (
        <>
          {' '}
          <button
            type="button"
            className="cursor-pointer text-foreground-info underline-offset-2 hover:underline"
            onClick={onRetry}
          >
            {translate('deviceScope.retry')}
          </button>
        </>
      ) : null}
    </p>
  );
}
