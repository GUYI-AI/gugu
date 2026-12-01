import { observable, runInAction } from 'mobx';
import { machineRegistry } from '@renderer/lib/machine-routing';

// Host identity comes from the account's device directory, including for hosts
// predating the assistant-project migration. This changes presentation only:
// original project/session ids, history, folders and routing remain intact.
const cloudHosts = observable.set<string>();

export function setCloudHostProjects(devices: readonly { id: string; cloudComputerHost?: true }[]): void {
  runInAction(() => cloudHosts.replace(devices.filter(device => device.cloudComputerHost).map(device => device.id)));
}

export function isCloudHostProject(project: { id: string }): boolean {
  const machine = machineRegistry.machineOf(project.id);
  return machine !== null && cloudHosts.has(machine);
}
