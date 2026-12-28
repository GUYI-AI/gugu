import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from '@gugu/core/local/childProcess';
import type { BoxSystem } from './box';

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
  // srt's NO_PROXY stands: `allowLocalBinding` lets a program connect to local ports itself, Gugu's among them.
  env: [],
  whyRefused: async () => ({ said: 'denied' }),
};
