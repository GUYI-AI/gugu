import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BRIDGE_VERBS, callRefusal, verbFacts, type AppHost } from './bridge-protocol';
import { HOST_CALLS, HOST_EVENTS, hostMembers } from './host-calls';

/**
 * Who has a member is its row's `hosts` (`VerbFacts.hosts`), and nothing else: every host's `gugu` is built from it and
 * every host's door refuses by it. These pin the table to what each host really does.
 */
const HOSTS: AppHost[] = ['page', 'phone', 'program', 'background'];
const hosted = (hosts: readonly AppHost[] | undefined, host: AppHost) => hosts === undefined || hosts.includes(host);
const keys = (members: Record<string, unknown>) => Object.entries(members).flatMap(([head, value]) =>
  typeof value === 'function' ? [head] : Object.keys(value as Record<string, unknown>).map((tail) => `${head}.${tail}`)).sort();

describe('hosts: the one fact of who has a member', () => {
  it.each(HOSTS)('%s: its gugu is exactly the rows that name it, and its door lets those through', (host) => {
    const expected = [
      ...Object.entries(HOST_CALLS).filter(([, row]) => hosted(verbFacts(row.verb)?.hosts, host)).map(([member]) => member),
      ...Object.entries(HOST_EVENTS).filter(([, row]) => hosted((row as { hosts?: readonly AppHost[] }).hosts, host)).map(([member]) => member),
    ].sort();
    expect(keys(hostMembers(host, async () => undefined, () => () => {}))).toEqual(expected);
    const caller = host === 'page' || host === 'phone' ? { kind: host, has: () => true, gesture: true, widget: false } : { kind: host, has: () => true };
    for (const [verb, facts] of Object.entries(BRIDGE_VERBS) as [string, { hosts?: readonly AppHost[] }][]) {
      const refusal = callRefusal(verb, {}, caller);
      if (hosted(facts.hosts, host)) expect(refusal?.message ?? '', verb).not.toContain('has none');
      else expect(refusal, verb).toMatchObject({ code: 'invalid' });
    }
  });

  // The phone answers its verbs itself (phoneAppHost's switch, phoneAppAnswers), or has the computer do them (`machine`).
  it('the phone has a branch for every verb its rows give it, and no branch for one they do not', () => {
    const source = ['../../../components/appSlot/phoneAppHost.ts', '../../../components/appSlot/phoneAppAnswers.ts']
      .map((path) => readFileSync(new URL(path, import.meta.url), 'utf-8')).join('\n');
    const branches = new Set([...source.matchAll(/case '(\w+)':/g)].map((match) => match[1]!).filter((name) => Object.hasOwn(BRIDGE_VERBS, name)));
    for (const [verb, facts] of Object.entries(BRIDGE_VERBS) as [string, { hosts?: readonly AppHost[]; machine?: unknown }][]) {
      const phone = hosted(facts.hosts, 'phone');
      if (phone && !facts.machine) expect(branches.has(verb), `${verb} is the phone's but it has no branch`).toBe(true);
      if (!phone) expect(branches.has(verb), `${verb} is not the phone's but it has a branch`).toBe(false);
    }
  });

  // Another machine checks a call it is asked to do as a program's (app-call-from-machine.ts).
  it('a verb that follows a machine is a program\'s, so the machine it goes to does it', () => {
    for (const [verb, facts] of Object.entries(BRIDGE_VERBS) as [string, { hosts?: readonly AppHost[]; machine?: unknown }][]) {
      if (facts.machine) expect(hosted(facts.hosts, 'program'), verb).toBe(true);
    }
  });

  // Main tells a program only what it `hear`s for one (app-program-surface.ts createProgramCaller): its surfaces, its task
  // pages, its projections' sources, its context and the files it watches. Any other event would be a listener that never fires.
  it('a program listens only to what main tells a program', () => {
    const heard = Object.entries(HOST_EVENTS).filter(([, row]) => hosted((row as { hosts?: readonly AppHost[] }).hosts, 'program')).map(([member]) => member);
    expect(heard.sort()).toEqual(['onContextChanged', 'onFilesChanged', 'onProjectionSource', 'onSurface', 'onTaskPage']);
  });
});
