import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from '@gugu/core/local/childProcess';
import type { BoxSystem } from './box';

/** srt's profile lets a program see how every other one on the computer was started, its variables included: keys are among them. */
const OWN_PROCESSES = '\n(deny process-info*)\n(allow process-info* (target same-sandbox))\n(allow process-info* (target self))\n';
/** It also lets a program call the system's keychain service, which nothing inside is to use. */
const NO_KEYCHAIN = '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))\n';
/** The profile as it stands, quoted, in the command srt makes. */
const PROFILE = /'\(version 1\)(?:[^']|'"'"'|'\\'')*(?=')/;

export const mac: BoxSystem = {
  system: new Set(['bin', 'sbin', 'usr', 'etc', 'opt', 'var', 'dev', 'nix', 'run', 'private', 'cores', 'System', 'Library', 'Applications', '.vol', '.file', '.nofollow', '.resolve']),
  temp: ['/private/tmp', '/private/var/tmp', '/private/var/folders'],
  // Where Apple's /usr/bin/git and the like keep which program they stand for.
  get needed() { return [join(realpathSync(tmpdir()), 'xcrun_db')]; },
  // By path, there or not; and what is not there must be readable too, or git takes it for forbidden and stops.
  ruled: (paths) => paths,
  lostProgram: async () => undefined,
  bundle: (file) => /^.*?\.app(?=\/)/.exec(file)?.[0],
  // They keep it for each home folder, and inside they cannot: each start would look again, for seconds, and complain. Without
  // Apple's tools there is nothing to look up.
  prepare: (env) => promisify(execFile)('/bin/sh', ['-c', 'xcode-select -p && for tool in git python3 make clang; do xcrun -f $tool; done'], { env }).then(() => undefined, () => undefined),
  closed(argv) {
    const at = argv.findIndex((part) => PROFILE.test(part));
    if (at < 0) throw new Error('srt gave no profile to close');
    return argv.with(at, argv[at]!.replace(PROFILE, (profile) => profile + OWN_PROCESSES + NO_KEYCHAIN));
  },
  // Without the keychain service a program that asks the system for its root certificates gets none, and one built on
  // rustls then trusts nothing: OpenSSL's variable names them a file, rustls and Homebrew's programs read it too.
  defaults: ({ roots }) => ({ SSL_CERT_FILE: roots }),
  whyRefused: async () => ({ said: 'denied' }),
};
