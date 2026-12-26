import { promisify } from 'node:util';
import { execFile } from '@gugu/core/local/childProcess';
import type { BoxSystem } from './box';

/** srt's profile lets a program see how every other one on the computer was started, its variables included: keys are among them. */
const OWN_PROCESSES = '\n(deny process-info*)\n(allow process-info* (target same-sandbox))\n(allow process-info* (target self))\n';
/** The profile as it stands, quoted, in the command srt makes. */
const PROFILE = /'\(version 1\)(?:[^']|'"'"'|'\\'')*(?=')/;

export const mac: BoxSystem = {
  system: new Set(['bin', 'sbin', 'usr', 'etc', 'opt', 'var', 'dev', 'nix', 'run', 'private', 'cores', 'System', 'Library', 'Applications', '.vol', '.file', '.nofollow', '.resolve']),
  temp: ['/private/tmp', '/private/var/tmp', '/private/var/folders'],
  needed: [],
  // By path, there or not; and what is not there must be readable too, or git takes it for forbidden and stops.
  ruled: (paths) => paths,
  lostProgram: async () => undefined,
  bundle: (file) => /^.*?\.app(?=\/)/.exec(file)?.[0],
  // Apple's /usr/bin/git and the like keep what they found in a temp folder that is hidden inside: there each start took seconds.
  behindUsrBin: () => promisify(execFile)('/usr/bin/xcode-select', ['-p']).then(({ stdout }) => `${stdout.trim()}/usr/bin`, () => undefined),
  closed(argv) {
    const at = argv.findIndex((part) => PROFILE.test(part));
    if (at < 0) throw new Error('srt gave no profile to close');
    return argv.with(at, argv[at]!.replace(PROFILE, (profile) => profile + OWN_PROCESSES));
  },
  whyRefused: async () => ({ said: 'denied' }),
};
