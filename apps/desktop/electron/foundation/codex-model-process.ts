import { spawnOwnedChild, type OwnedChild } from '@gugu/session-core/exec';

/**
 * Codex processes asked for their model table that have not answered yet (each its own process group). One read may
 * take minutes, so the app's quit legs in main.ts reap them: a signal exit does not take a detached group with it.
 */
const reading = new Set<OwnedChild>();
let stops = 0;

/** The app is quitting, or this account's process is stopping: no read outlives it. */
export function killAllCodexModelReadsSync(): void {
  stops += 1;
  for (const owned of reading) owned.kill('SIGKILL');
}

/** `codex debug models --bundled`: the table the binary carries, without a sign-in or a request. */
export async function runCodexModelRead(
  spawnContext: () => Promise<{ cli: string; agentEnv: NodeJS.ProcessEnv }>,
  timeoutMs: number,
): Promise<string> {
  const before = stops;
  const { cli, agentEnv } = await spawnContext();
  if (stops !== before) throw new Error('codex was not asked for its models: the app is stopping');
  return new Promise((resolve, reject) => {
    const owned = spawnOwnedChild(cli, ['debug', 'models', '--bundled'], {
      env: agentEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'], onError: reject,
    });
    reading.add(owned);
    let stdout = '';
    let stderr = '';
    const late = setTimeout(() => owned.kill('SIGKILL'), timeoutMs);
    owned.child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    owned.child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
    owned.child.once('close', (code, signal) => {
      clearTimeout(late);
      reading.delete(owned);
      if (code === 0) resolve(stdout);
      else reject(new Error(`codex debug models ${signal ? `stopped by ${signal}` : `exited with code ${code}`}: ${stderr.trim()}`));
    });
  });
}
