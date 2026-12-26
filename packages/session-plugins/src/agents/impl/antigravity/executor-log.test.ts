import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@gugu/session-core/acp';
import type { AcpClient } from '@gugu/session-core/agents/plugins';
import { pluginRegistry } from '../../registry';
import { withLoggedTurnFailures } from './executor-log';
import { REFUSED_QUOTA, VERIFY_LINK } from './refusal.fixture';

// The line agy 1.6.4 logged for each refused model call (fake endpoint, 2026-12-24).
const REFUSED = 'E1224 19:01:06.197253     438 errorreport.go:271] agent executor error: generating and executing: INVALID_ARGUMENT (code 400): Unable to process input\n';

const running: NormalizedEvent = { kind: 'agent_state', source: 'request', state: 'running' };
const ended: NormalizedEvent = { kind: 'agent_state', source: 'request', state: 'idle', stopReason: 'end_turn' };
const says = (text: string): NormalizedEvent => ({ kind: 'message', role: 'assistant', messageId: 'step-1', text } as NormalizedEvent);
const usage = { kind: 'usage', usage: { contextUsed: 12, contextSize: 1000, cost: null } } as NormalizedEvent;
const tool = { kind: 'tool_call', toolCallId: 't1', toolName: 'read_file' } as NormalizedEvent;

describe('a turn agy gave up on', () => {
  let dir: string;
  let file: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agy-log-')); file = join(dir, 'agy.log'); writeFileSync(file, ''); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  /** Plays one turn's events; a string is a line agy writes to its log at that point. */
  function turn(...steps: (NormalizedEvent | string)[]) {
    const seen: NormalizedEvent[] = [];
    const client = withLoggedTurnFailures(() => ({ sessionEvent: ({ event }) => { seen.push(event); } } as AcpClient), file)({} as never);
    for (const step of [running, ...steps, ended]) {
      if (typeof step === 'string') appendFileSync(file, step);
      else client.sessionEvent({ sessionId: 's', event: step });
    }
    return { end: seen.at(-1) as Extract<NormalizedEvent, { kind: 'agent_state' }> & { state: 'idle' }, seen };
  }

  it('fails when agy logged the refusal, keeping what it said', () => {
    const { end, seen } = turn(says('\n⚠ Unable to process input\n'), REFUSED);
    expect(end).toMatchObject({ stopReason: 'error', error: { message: 'INVALID_ARGUMENT (code 400): Unable to process input' } });
    expect(seen).toContainEqual(says('\n⚠ Unable to process input\n'));
  });

  it('fails when the call after a tool is refused, though an earlier call reported usage', () => {
    expect(turn(usage, tool, REFUSED, says('\n⚠ Unable to process input\n')).end.stopReason).toBe('error');
  });

  // Each part of a model stream arrives as its own chunk, so these are the same bytes as agy's own notice.
  it.each([
    [['Here is the plan.\n', '\n⚠ Back up the database first.\n', 'Then run the migration.\n']],
    [['Step 1: stop the service.', '\n⚠ This drops the table.\n\nStep 2: restart it.\n']],
    [['\n⚠ Back up first.\n']],
  ])('leaves a streamed reply with a warning line alone: %j', (chunks) => {
    const { end, seen } = turn(...chunks.map(says), usage);
    expect(end).toEqual(ended);
    expect(seen.filter((event) => event.kind === 'message')).toEqual(chunks.map(says));
    // Nor does wording decide it when the endpoint reports no usage.
    expect(turn(...chunks.map(says)).end).toEqual(ended);
  });

  it('is not failed by a subagent the main conversation recovered from', () => {
    expect(turn(usage, tool, REFUSED, says('Done.'), usage).end).toEqual(ended);
  });

  it('names the error that ended the turn when a subagent was refused before it', () => {
    const { end } = turn(usage, tool, REFUSED.replace('Unable to process input', 'subagent refused'), REFUSED);
    expect(end).toMatchObject({ error: { message: 'INVALID_ARGUMENT (code 400): Unable to process input' } });
  });

  it('carries the page Google gave when the account was refused at session start', () => {
    writeFileSync(file, REFUSED_QUOTA);
    const refused = REFUSED.replace('INVALID_ARGUMENT (code 400): Unable to process input', 'PERMISSION_DENIED (code 403): Verify your account to continue.');
    expect(turn(says('\n⚠ Verification Required\n'), refused).end).toMatchObject({ stopReason: 'error', _meta: { helpLink: VERIFY_LINK } });
    // Another failure of the same process is not that refusal.
    expect(turn(REFUSED).end).not.toHaveProperty('_meta');
  });

  it('reads only what this turn added to the log', () => {
    writeFileSync(file, REFUSED);
    expect(turn(says('\n⚠ Back up first.\n')).end).toEqual(ended);
  });

  it('tells agy to log to the file the spawn names', () => {
    const root = join(dir, '.gemini');
    const spawn = pluginRegistry.get('antigravity')!.behavior.acp!.buildSpawn({ cwd: dir, cli: '/gugu/agy', env: { GEMINI_HOME: root } });
    expect(spawn.args[spawn.args.indexOf('--log-file') + 1]).toBe(spawn.harnessLog);
    spawn.release!();
  });
});
