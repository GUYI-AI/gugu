import { promisify } from 'node:util';
import { execFile } from '@gugu/core/local/childProcess';
import type { BoxSystem } from './box';

export const mac: BoxSystem = {
  // By path, there or not.
  ruled: (paths) => paths,
  bundle: (file) => /^.*?\.app(?=\/)/.exec(file)?.[0],
  // They keep it for each home folder, and inside they cannot: each start would look again, for seconds, and complain. Without
  // Apple's tools there is nothing to look up.
  prepare: (env) => promisify(execFile)('/bin/sh', ['-c', 'xcode-select -p && for tool in git python3 make clang; do xcrun -f $tool; done'], { env }).then(() => undefined, () => undefined),
  // srt's NO_PROXY stands: `allowLocalBinding` lets a program connect to local ports itself, Gugu's among them.
  env: [],
  whyRefused: async () => ({ said: 'denied' }),
};
