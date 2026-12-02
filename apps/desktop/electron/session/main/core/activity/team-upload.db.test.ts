import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { ActivityObservation } from '@shared/core/activity';
import { ActivityJournal } from './journal';
import { createTeamActivityUpload, teamActivityEvent } from './team-upload';

describe('team activity delivery', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  beforeEach(async () => { fixture = await openFixture('empty'); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); fixture.close(); });

  it('keeps offline batches on disk until a receipt and never transfers rows across accounts', async () => {
    const sql = fixture.sqlite;
    let owner: string | null = null;
    let online = false;
    const accepted = new Map<string, Set<string>>();
    const seen = new Map<string, number>();
    let journal!: ActivityJournal;
    function start() {
      const upload = createTeamActivityUpload({
        owner: () => owner,
        async send(actor, batch) {
          if (!online) throw new Error('offline');
          const ids = accepted.get(actor) ?? new Set<string>();
          accepted.set(actor, ids);
          for (const row of batch) {
            const key = teamActivityEvent(row, 'device').event_id;
            ids.add(key); seen.set(key, (seen.get(key) ?? 0) + 1);
          }
          if (seen.get('first') === 1 && actor === 'A') throw new Error('lost acknowledgement');
        },
        failed: () => {},
      }, () => journal);
      journal = new ActivityJournal(sql, Date.now, upload);
      return upload;
    }
    const row = (id: string, kind: ActivityObservation['kind'] = 'session.renamed') => {
      journal.append({ event_id: id, observed_at: Date.now(), occurred_at: null, kind });
    };
    let upload = start();
    row('before-sign-in');
    owner = 'A'; row('first'); row('first');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(journal.pendingUpload('A').map(x => x.event.event_id)).toEqual(['first']);
    upload.stop();
    owner = 'B'; online = true;
    upload = start(); row('B-end', 'session.turn_recorded');
    await vi.advanceTimersByTimeAsync(0);
    expect([...accepted.get('B')!]).toEqual(['B-end']);
    owner = 'A'; upload.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(journal.pendingUpload('A')).toHaveLength(1);
    upload.connected();
    await vi.advanceTimersByTimeAsync(0);
    expect([...accepted.get('A')!]).toEqual(['first']);
    expect(seen.get('first')).toBe(2);
    expect(journal.pendingUpload('A')).toEqual([]);
    upload.stop();
  });

  it('batches until five minutes or a committed turn and sends only named metadata', async () => {
    const send = vi.fn(async () => {});
    const upload = createTeamActivityUpload({ owner: () => 'A', send, failed: error => { throw error; } }, () => journal);
    const journal = new ActivityJournal(fixture.sqlite, Date.now, upload);
    const row = { event_id: 'stable', observed_at: Date.now(), occurred_at: null, kind: 'session.input_submitted' as const,
      object_id: 'local-only', related_object_id: 'local-only' };
    journal.append(row);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(send).not.toHaveBeenCalled();
    const [first] = journal.pendingUpload('A');
    expect(JSON.parse(JSON.stringify(teamActivityEvent(first!, 'device')))).toEqual({
      event_id: 'stable', occurred_at: new Date(row.observed_at).toISOString(), kind: row.kind, device_id: 'device',
      session_id: null, agent_user_id: null, detail: {},
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(1);
    journal.append({ ...row, event_id: 'next' });
    journal.append({ ...row, event_id: 'turn-end', kind: 'session.turn_recorded' });
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(send).toHaveBeenCalledTimes(2);
    upload.stop();
  });
});
