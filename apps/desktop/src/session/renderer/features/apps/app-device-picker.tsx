import { observable, reaction, runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import type { ExtensionDevice } from '@shared/extensions/bridge-protocol';
import type { AppChooseDeviceAsk } from '@shared/extensions/host-actions';
import { encodeTypedId } from '@gugu/core/shared/typedId.mjs';
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives';
import { DeviceScopePicker, machineRoster } from '@renderer/features/remote-hosts/device-scope-picker';
import { DeviceScopeStore, LOCAL_DEVICE_SCOPE } from '@renderer/features/remote-hosts/device-scope-store';
import { machineChoiceFromHost } from '@renderer/features/remote-hosts/machine-choice';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';

/**
 * API 81 `<gugu-device-picker>`: the App places the button, the host draws the list (the one Settings uses) over the page.
 * One choice per App, as each host module has one (`DeviceScopeStore`); main is told the picked computer, never the list.
 * An element with `own` (89) keeps its own: the list opens on what it holds, and what is picked there is the answer.
 */
const scopes = observable.map<string, DeviceScopeStore>({}, { deep: false });
type Open = { extensionId: string; store: DeviceScopeStore; at: DOMRect; container: HTMLElement; close: () => void };
const shown = observable.box<Open | null>(null, { deep: false });

function scopeOf(extensionId: string): DeviceScopeStore {
  const known = scopes.get(extensionId);
  if (known) return known;
  const store = new DeviceScopeStore(`gugu.app.${extensionId}.device`);
  runInAction(() => scopes.set(extensionId, store));
  return store;
}

/**
 * Opens the list at the pressed element (the page's CSS px, scaled to the guest's box); resolves once it closes: with `own`,
 * to the computer picked when that is another than `value`, else null.
 */
export function chooseAppDevice(guest: HTMLElement, container: HTMLElement | null, ask: AppChooseDeviceAsk): Promise<string | null> {
  const box = guest.getBoundingClientRect(), scale = box.width / ask.viewport;
  shown.get()?.close();
  const held = ask.value ?? '';
  const store = ask.own ? new DeviceScopeStore(null, held) : scopeOf(ask.extensionId);
  return new Promise((resolve) => {
    const open: Open = {
      extensionId: ask.extensionId, store, container: container ?? guest.ownerDocument.body,
      at: new DOMRect(box.x + ask.x * scale, box.y + ask.y * scale, ask.width * scale, ask.height * scale),
      close: () => {
        if (shown.get() !== open) return;
        runInAction(() => shown.set(null));
        guest.focus();
        resolve(ask.own && store.selected !== held ? store.selected : null);
      },
    };
    runInAction(() => shown.set(open));
  });
}

/** The shell's layer for that list, mounted once, drawn in whichever window the page is, above an App's page shown as a modal. */
export const AppDevicePickerLayer = observer(function AppDevicePickerLayer() {
  const open = shown.get();
  if (!open) return null;
  return (
    <UiPortalContainerProvider value={open.container} zIndex="var(--z-settings-modal)">
      <DeviceScopePicker key={open.extensionId} store={open.store} popup={{ at: open.at, onClose: open.close }} />
    </UiPortalContainerProvider>
  );
});

/** null while an App's chosen machine is not known yet (machine list not read): nothing is reported, ❌ this computer. */
function pickedDevices(): Record<string, ExtensionDevice> | null {
  const picked: Record<string, ExtensionDevice> = {};
  for (const [extensionId, store] of scopes) {
    const deviceId = store.effective(machineRoster);
    if (deviceId === null) return null;
    const device = deviceId === LOCAL_DEVICE_SCOPE ? null : remoteHostsStore.device(deviceId);
    if (!device) continue;
    const { label, isOnline } = machineChoiceFromHost(device, remoteHostsStore.connectionState(deviceId));
    picked[extensionId] = { id: encodeTypedId('device', deviceId), name: label, online: isOnline };
  }
  return picked;
}

/** Tells main each App's pick, now and whenever one changes or its computer goes on or offline. */
export function reportPickedDevices(): () => void {
  return reaction(() => JSON.stringify(pickedDevices()), (devices) => {
    if (devices === 'null') return;
    void rpc.extensions.setPickedDevices({ devices: JSON.parse(devices) as Record<string, ExtensionDevice> })
      .catch((error: unknown) => log.warn('The picked computers could not be reported:', error));
  }, { fireImmediately: true });
}
