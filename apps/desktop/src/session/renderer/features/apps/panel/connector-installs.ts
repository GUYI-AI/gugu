import { observable, runInAction } from 'mobx';
import { replicaAccount } from '@/lib/replica';
import type { LibraryMcpInstall } from '@shared/mcp-library';

// An install goes on after its card is closed: the catalog row and a reopened card read how it stands from here.

export type ConnectorInstallFailure = Exclude<LibraryMcpInstall, { status: 'ok' }> | { status: 'error'; message: string };
export type ConnectorInstall = { running: true } | { running: false; failure: ConnectorInstallFailure };

export const installState = (install: ConnectorInstall | undefined) => ({
  installing: install?.running === true,
  stopped: install?.running === false ? install.failure : null,
});

const installs = observable.map<string, ConnectorInstall>();
const keyOf = (host: string, server: string) => `${replicaAccount().id}\n${host}\n${server}`;

export const connectorInstall = (host: string, server: string): ConnectorInstall | undefined => installs.get(keyOf(host, server));

export const forgetConnectorInstall = (host: string, server: string): void => {
  runInAction(() => installs.delete(keyOf(host, server)));
};

/** Runs one install, unless that connector's is already under way. */
export async function runConnectorInstall(
  host: string, server: string, install: () => Promise<LibraryMcpInstall>, messageOf: (error: unknown) => string,
): Promise<void> {
  const key = keyOf(host, server);
  if (installs.get(key)?.running) return;
  const set = (value: ConnectorInstall | null) => runInAction(() => {
    if (value) installs.set(key, value);
    else installs.delete(key);
  });
  set({ running: true });
  try {
    const result = await install();
    set(result.status === 'ok' ? null : { running: false, failure: result });
  } catch (error) {
    set({ running: false, failure: { status: 'error', message: messageOf(error) } });
  }
}
