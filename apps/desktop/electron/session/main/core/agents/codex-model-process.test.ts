import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { killAllCodexModelReadsSync, runCodexModelRead } from '../../../../foundation/codex-model-process';

const dir = mkdtempSync(join(tmpdir(), 'codex-read-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A codex that never answers: it and the process it started write their pids, then wait. */
function hungCodex(name: string) {
  const cli = join(dir, name);
  const pids = `${cli}.pids`;
  writeFileSync(cli, `#!/bin/sh\nsleep 60 &\necho "$$ $!" > ${pids}\nwait\n`);
  chmodSync(cli, 0o755);
  return {
    context: async () => ({ cli, agentEnv: process.env }),
    started: () => vi.waitFor(() => {
      const found = readFileSync(pids, 'utf8').trim().split(' ').map(Number);
      expect(found).toHaveLength(2);
      return found;
    }),
  };
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe.skipIf(process.platform === 'win32')('reading codex its model table', () => {
  it('leaves no process behind when the app stops with a read still running', async () => {
    const codex = hungCodex('quit');
    const read = runCodexModelRead(codex.context, 60_000);
    const rejected = expect(read).rejects.toThrow('stopped by SIGKILL');
    const pids = await codex.started();
    killAllCodexModelReadsSync();
    await rejected;
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]));
  });

  it('starts nothing when the app stops before codex is found', async () => {
    const context = vi.fn(async () => { killAllCodexModelReadsSync(); return { cli: join(dir, 'never'), agentEnv: process.env }; });
    await expect(runCodexModelRead(context, 60_000)).rejects.toThrow('the app is stopping');
  });

  it('ends a hung codex at its limit, with everything it started', async () => {
    const codex = hungCodex('hung');
    const read = runCodexModelRead(codex.context, 500);
    const rejected = expect(read).rejects.toThrow('stopped by SIGKILL');
    const pids = await codex.started();
    await rejected;
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]));
  });
});
