import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, sep } from 'node:path';
import type { BoxSystem } from './box';

const SYSTEM = new Set(['bin', 'sbin', 'lib', 'lib32', 'lib64', 'libx32', 'usr', 'etc', 'opt', 'nix', 'snap', 'dev', 'proc', 'sys']);

/** Lets bwrap alone past Ubuntu's rule against user namespaces (on since 23.10), for good. Tried on Ubuntu 24.04. */
const ALLOW_BWRAP = String.raw`printf 'abi <abi/4.0>,\ninclude <tunables/global>\nprofile bwrap /usr/bin/bwrap flags=(unconfined) {\n  userns,\n}\n' | sudo tee /etc/apparmor.d/bwrap && sudo apparmor_parser -r /etc/apparmor.d/bwrap`;

export const linux: BoxSystem = {
  system: SYSTEM,
  temp: [],
  // NixOS keeps its programs in the first; /etc/resolv.conf often points into the second.
  needed: ['/run/current-system', '/run/systemd/resolve'],
  // It mounts, so only for what is there.
  ruled: (paths) => paths.filter((path) => existsSync(path)),
  // What is hidden is mounted over, links with it: a program named through a linked folder would not be found.
  async lostProgram(files) {
    for (const file of files) if (!SYSTEM.has(file.split(sep)[1]!) && await realpath(dirname(file)) !== dirname(file)) return file;
    return undefined;
  },
  bundle: () => undefined,
  prepare: async () => undefined,
  // Loopback inside is the box's own: by `localhost` or `::1` a program reaches what runs inside. Gugu's own services are
  // addressed as 127.0.0.1, which goes through the proxy, the only way out.
  env: ['NO_PROXY=localhost,::1', 'no_proxy=localhost,::1'],
  async whyRefused() {
    const ubuntu = await readFile('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').then((on) => on.trim() === '1', () => false);
    return ubuntu ? { said: 'ubuntu', command: ALLOW_BWRAP } : { said: 'denied' };
  },
};
