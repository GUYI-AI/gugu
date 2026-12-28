import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { BoxSystem } from './box';

/** Lets bwrap alone past Ubuntu's rule against user namespaces (on since 23.10), for good. Tried on Ubuntu 24.04. */
const ALLOW_BWRAP = String.raw`printf 'abi <abi/4.0>,\ninclude <tunables/global>\nprofile bwrap /usr/bin/bwrap flags=(unconfined) {\n  userns,\n}\n' | sudo tee /etc/apparmor.d/bwrap && sudo apparmor_parser -r /etc/apparmor.d/bwrap`;

export const linux: BoxSystem = {
  // It mounts, so only for what is there.
  ruled: (paths) => paths.filter((path) => existsSync(path)),
  bundle: () => undefined,
  prepare: async () => undefined,
  // srt's NO_PROXY sends local addresses past the proxy, but loopback inside is the box's own: the proxy is the only way to
  // Gugu's ports.
  env: ['NO_PROXY=', 'no_proxy='],
  async whyRefused() {
    const ubuntu = await readFile('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').then((on) => on.trim() === '1', () => false);
    return ubuntu ? { said: 'ubuntu', command: ALLOW_BWRAP } : { said: 'denied' };
  },
};
