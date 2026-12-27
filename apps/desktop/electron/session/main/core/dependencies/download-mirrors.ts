// Where a runtime Gugu puts on a computer comes from: the upstream, or a copy kept in China. Agent CLI installs and
// connector runtimes both choose here.

import { sampleInstallArchive } from './install-source-race';
import { createInstallTransport } from './install-source-transport';

export type DownloadMirror = 'official' | 'china';
const MIRRORS: readonly DownloadMirror[] = ['official', 'china'];

const SAMPLE_MS = 5_000;

const NODE_DIST: Record<DownloadMirror, string> = {
  official: 'https://nodejs.org/dist',
  china: 'https://registry.npmmirror.com/-/binary/node',
};

/** The official Node archive for this computer. */
export function nodeArchiveUrl(version: string, mirror: DownloadMirror): string {
  const platform = process.platform === 'win32' ? 'win' : process.platform;
  const suffix = process.platform === 'win32' ? '.zip' : '.tar.gz';
  return NODE_DIST[mirror] + '/v' + version + '/node-v' + version + '-' + platform + '-' + process.arch + suffix;
}

/** What mise needs to take Node from that mirror. */
export function nodeMirrorEnvironment(mirror: DownloadMirror): NodeJS.ProcessEnv {
  // mise resolves file names against it, so the last folder needs its slash. Never fall back to compiling Node.
  return { MISE_NODE_MIRROR_URL: NODE_DIST[mirror] + '/', MISE_NODE_COMPILE: '0' };
}

/** Both mirrors, the faster first. One that cannot be measured stays as the second try. */
export async function rankDownloadMirrors(urlOf: (mirror: DownloadMirror) => string, env: NodeJS.ProcessEnv): Promise<DownloadMirror[]> {
  const transport = createInstallTransport(env);
  const signal = AbortSignal.timeout(SAMPLE_MS);
  const speeds = await Promise.all(MIRRORS.map(async (mirror) => {
    try {
      return (await sampleInstallArchive(urlOf(mirror), transport.fetch, signal)).bytesPerSecond;
    } catch {
      return 0;
    }
  }));
  return [...MIRRORS].sort((a, b) => speeds[MIRRORS.indexOf(b)]! - speeds[MIRRORS.indexOf(a)]!);
}
