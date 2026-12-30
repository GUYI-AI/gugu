// #6264 分机器的模块各自的机器选择(owner:「整个资源库或者其他的都是分设备的」)。
//
// 一个窗口、一个账号;资源库、已安排、存储这类模块里的东西都是**某一台机器的**,模块顶上一个选择器,默认本机。
// 选的是**整个模块**看哪台机器 —— 资源库里切到 d22,提示词、智能体、集成、扩展全是 d22 的;❌ 按页各选各的。
//
// 记在工作区里(`modules`,每个模块一格,lib/workspace):重开还停在那台机器上 —— 人选的那台,下次多半还要看它(owner 12-05
// 「新建配置没有上次使用的记忆,经常选错」)。工作区是这台电脑上这个账号的,另一台电脑各看各的。选着的那台离线:照旧列着、
// 页上是它的只读缓存;不在名下了(被移除 / 换了账号)就回落本机,❌ 停在一台不存在的机器上。机器列表还没读到时不知道它在不在:
// 那段时间这一格是「未知」,❌ 先回落本机(重启后第一眼、第一下就落在本机上),模块也不做事。
import { makeAutoObservable, runInAction } from 'mobx';
import { onViewStateAccount } from '@/lib/viewStateTable';
import { readWorkspace, writeWorkspace } from '@/lib/workspace/workspace';
import { localMachineChoice, machineChoiceFromHost, type MachineChoice } from './machine-choice';
import type { HostConnectionState } from '@renderer/features/remote-hosts/connection-status';
import type { RemoteHostDevice } from '@/session/shared/remote-hosts';

export type ScopedRemoteDevice = {
  deviceId: string;
  /** 「在哪跑」里这台机器的名字。 */
  deviceLabel: string;
  online: boolean;
  lastSeenAt: string | null;
};

/** 「本机」那一行的 id(本机不在 remoteHostsStore 里)。 */
export const LOCAL_DEVICE_SCOPE = 'local';

/** The machine list as a scope reads it: whether it has been read yet, and which machines are on it. */
export type MachineRoster = { read: boolean; has: (deviceId: string) => boolean };

export class DeviceScopeStore {
  /** 用户选的那一台(可能此刻不在名下 —— 桥还没装好、或已被移除;读 `effective` 才是在用的那台)。 */
  selected: string;
  /** #2301 Q5: pages of this module now showing that machine's last copy, read-only (the heading says 「只读缓存」). */
  cachedViews = 0;

  /** `storageKey` null: a choice kept nowhere, for as long as its list is open. */
  constructor(private readonly storageKey: string | null, held = LOCAL_DEVICE_SCOPE) {
    const saved = () => (storageKey === null ? held : readWorkspace<string>('modules', storageKey) || LOCAL_DEVICE_SCOPE);
    this.selected = saved();
    makeAutoObservable<DeviceScopeStore, 'storageKey'>(this, { storageKey: false });
    // The account's workspace is here (this module may load before it), or another account's.
    if (storageKey !== null) onViewStateAccount(() => runInAction(() => { this.selected = saved(); }));
  }

  select(deviceId: string): void {
    this.selected = deviceId || LOCAL_DEVICE_SCOPE;
    if (this.storageKey !== null) writeWorkspace('modules', this.storageKey, this.selected === LOCAL_DEVICE_SCOPE ? undefined : this.selected);
  }

  /** A page shows the last copy read-only until the returned release is called. */
  holdCachedView(): () => void {
    this.cachedViews += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseCachedView();
    };
  }

  releaseCachedView(): void {
    this.cachedViews = Math.max(0, this.cachedViews - 1);
  }

  /**
   * 在用的那台:选的是本机,或选的那台在名下;列表读过了它不在,本机;列表还没读到,null(还不知道,❌ 当成本机)。
   * ❌ 不改写 `selected`(桥晚装好时它会回来)。
   */
  effective(roster: MachineRoster): string | null {
    if (this.selected === LOCAL_DEVICE_SCOPE || roster.has(this.selected)) return this.selected;
    return roster.read ? LOCAL_DEVICE_SCOPE : null;
  }
}
/** 已安排:进来只列本机的,别的机器在页上的选择器里切过去;没选中的机器不去读、也不报它离线。 */
export const automationsDeviceStore = new DeviceScopeStore('gugu.automations.device');
/** 设置(通用 → 仓库):左栏列头下一个选择,整个设置一起跟;界面、浏览器两页跟着这个窗口。 */
export const settingsDeviceStore = new DeviceScopeStore('gugu.settings.device');

/**
 * 选择器里的那几行:本机在前,然后名下别的机器(排序由选择器自己做,各入口同一份 `orderMachines`)。
 * 离线的照样列着、写「离线 · X 前」。个人助理住的那台不列(#7199 owner 10-15:用户看不到它住在哪)。
 */
export function deviceScopeTrayDevices(
  localLabel: string,
  hosts: ReadonlyArray<{ device: RemoteHostDevice; connection: HostConnectionState | null }>
): MachineChoice[] {
  return [
    localMachineChoice(LOCAL_DEVICE_SCOPE, localLabel),
    ...hosts.filter(({ device }) => !device.cloudComputerHost).map(({ device, connection }) => machineChoiceFromHost(device, connection)),
  ];
}
