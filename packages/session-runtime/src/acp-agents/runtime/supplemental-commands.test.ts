import type { AvailableCommand } from '@agentclientprotocol/sdk';
import type { AcpCommandDiscoveryContext } from '@gugu/session-core/agents/plugins';
import { isOk } from '@gugu/session-shared';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeAcpHarness, makeStartInput } from '../acp-test-support';
import { AcpRuntime } from './runtime';

/**
 * `IAcpBehavior.discoverCommands` (session-manager `discoverSupplementalCommands`): what the host found joins the
 * provider's own command list behind it, the provider's entry wins a shared name, and the read-only file port it is
 * handed answers a missing path with nothing instead of throwing.
 */
describe('supplemental command discovery', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('merges discovered commands behind the provider list and hands a never-throwing file port', async () => {
    const h = makeAcpHarness();
    const provider = h.deps.agentHost.resolveAcp('claude');
    if (!provider) throw new Error('test provider missing');
    let port: AcpCommandDiscoveryContext['fs'] | null = null;
    let release!: (commands: AvailableCommand[]) => void;
    const gate = new Promise<AvailableCommand[]>((resolve) => { release = resolve; });
    provider.behavior.discoverCommands = async (ctx) => {
      port = ctx.fs;
      return gate;
    };
    const rt = new AcpRuntime(h.deps);
    h.agent.newSession.mockResolvedValueOnce({
      sessionId: 'session-1',
      availableCommands: [{ name: 'review', description: 'Review', input: null }],
    });

    const started = await rt.startSession(makeStartInput({ sessionId: 'conv-discovered' }));
    expect(isOk(started)).toBe(true);
    // Released after the start: the merged list is pushed to a ready session, no race with session/new.
    release([
      { name: 'review', description: 'Discovered review', input: null },
      { name: 'alpha', description: 'Alpha', input: null },
    ]);
    const commands = () => rt.sessionLiveModels('conv-discovered')?.states.config.snapshot().data.availableCommands ?? [];
    await vi.waitFor(() => expect(commands().map((command) => command.name)).toEqual(['review', 'alpha']));
    expect(commands().find((command) => command.name === 'review')?.description).toBe('Review');
    expect(commands().find((command) => command.name === 'alpha')?.description).toBe('Alpha');

    if (!port) throw new Error('discoverCommands never ran');
    const fs: AcpCommandDiscoveryContext['fs'] = port;
    const root = await mkdtemp(join(tmpdir(), 'gugu-discovery-'));
    dirs.push(root);
    await mkdir(join(root, 'skills', 'alpha'), { recursive: true });
    await writeFile(join(root, 'skills', 'note.md'), 'hello');
    expect(await fs.listDirs(join(root, 'skills'))).toEqual(['alpha']);
    expect(await fs.listFiles(join(root, 'skills'))).toEqual(['note.md']);
    expect(await fs.readText(join(root, 'skills', 'note.md'))).toBe('hello');
    expect(await fs.listDirs(join(root, 'absent'))).toEqual([]);
    expect(await fs.listFiles(join(root, 'absent'))).toEqual([]);
    expect(await fs.readText(join(root, 'absent.md'))).toBeNull();
    await rt.dispose();
  });
});
