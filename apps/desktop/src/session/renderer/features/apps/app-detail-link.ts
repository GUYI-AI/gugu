import type { AppDetailLink } from '@gugu/core/shared/ui/guguLink';
import { cachedDevicesAccount, readCachedDevices } from '@/store/devicesCache';
import { revealSessionpage } from '@/hooks/useSessionpageReveal';
import { rpcOn } from '@renderer/lib/ipc';
import { appState } from '@renderer/lib/stores/app-state';
import { LOCAL_DEVICE_SCOPE } from '@renderer/features/remote-hosts/device-scope-store';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { currentAppsLocation, openAppsLocation } from './apps-location';

function linkedDeviceScope(deviceId: string | undefined, ownerId: string): string {
  if (!deviceId) return LOCAL_DEVICE_SCOPE;
  const device = cachedDevicesAccount() === ownerId ? readCachedDevices().find((row) => row.device_id === deviceId) : undefined;
  if (!device) throw new Error(`Device ${deviceId} is not registered to your account.`);
  if (device.is_current_device) return LOCAL_DEVICE_SCOPE;
  if (!remoteHostsStore.device(deviceId)) throw new Error(`Device ${deviceId} is unavailable; open Devices and reconnect it.`);
  return deviceId;
}

function navigateToLinkedApp(target: AppDetailLink, scope: string) {
  // Every way into the Apps page names a place on it (apps-location); a link goes from where the page was last.
  const here = currentAppsLocation();
  const device = scope === LOCAL_DEVICE_SCOPE ? undefined : scope;
  if (target.kind === 'agent-app-detail') {
    // Over the page as it stands it closes back to it; over the Installed page it is a step, so closing returns to it.
    const overPage = appState.navigation.currentViewId === 'apps' && !here.installed;
    appState.navigation.navigate('apps', {
      location: { ...here, installed: undefined },
      agentDetail: { ...target, deviceId: device },
      ...(overPage ? { agentDetailFrom: 'apps' } : {}),
    });
  } else {
    const fromInventory = appState.navigation.currentViewId === 'apps' && !here.detail && here.installed?.deviceId === device;
    openAppsLocation({
      ...here,
      installed: fromInventory ? here.installed : undefined,
      deviceId: device,
      detail: { extensionId: target.extensionId, ...(target.variant ? { variant: target.variant } : {}), ...(target.fromApp ? { fromApp: true } : {}) },
    });
  }
}

/** Validate the named host before opening a detail that can act on it. */
export async function openAppDetailLink(target: AppDetailLink, ownerId: string, isCurrent = () => true) {
  const scope = linkedDeviceScope(target.deviceId, ownerId);
  if (target.deviceId && target.kind === 'app-detail' && target.variant) {
    const result = await rpcOn(scope === LOCAL_DEVICE_SCOPE ? null : scope).extensions.variants(target.extensionId);
    if (!result.success || !result.data) throw new Error(result.error ?? 'The installed App is unavailable on that device.');
    if (!result.data.variants.some((row) => row.name === target.variant)) throw new Error(`Variant ${target.variant} is no longer installed on that device.`);
  }
  if (!isCurrent()) return;
  revealSessionpage();
  navigateToLinkedApp(target, scope);
}
