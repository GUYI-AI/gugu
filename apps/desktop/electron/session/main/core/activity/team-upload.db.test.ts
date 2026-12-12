import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { ActivityObservation } from '../../../../foundation/activity-contract';
import { ActivityJournal } from './journal';
import { createTeamActivityUpload, teamActivityEvent, teamActivityRpcError, TeamActivityUploadError, type TeamActivityTransport } from './team-upload';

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
          if (!online) throw new TeamActivityUploadError('offline', 'offline');
          const ids = accepted.get(actor) ?? new Set<string>();
          accepted.set(actor, ids);
          for (const row of batch) {
            const key = teamActivityEvent(row, 'device').event_id;
            ids.add(key); seen.set(key, (seen.get(key) ?? 0) + 1);
          }
          if (seen.get('first') === 1 && actor === 'A') throw new TeamActivityUploadError('offline', 'lost acknowledgement');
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
    expect(journal.pendingUpload('A').map(x => x.eventId)).toEqual(['first']);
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

  it('keeps a refused batch until an auth or batch event, regardless of unrelated cloud answers', async () => {
    const refusal = teamActivityRpcError(400, { code: 'P0001', message: 'team_request_refused', details: '403', hint: 'forbidden' });
    const send = vi.fn<TeamActivityTransport['send']>().mockRejectedValue(refusal);
    const upload = createTeamActivityUpload({ owner: () => 'A', send, failed: vi.fn() }, () => journal);
    const journal = new ActivityJournal(fixture.sqlite, Date.now, upload);
    journal.append({ event_id: 'first', kind: 'session.renamed', observed_at: Date.now(), occurred_at: null });
    journal.append({ event_id: 'held', kind: 'session.turn_recorded', observed_at: Date.now(), occurred_at: null });
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 100; i++) { upload.connected(); await vi.advanceTimersByTimeAsync(0); }
    await vi.advanceTimersByTimeAsync(600_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(journal.pendingUpload('A').map(row => row.eventId)).toEqual(['first', 'held']);
    send.mockResolvedValue(undefined);
    upload.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
    expect(journal.pendingUpload('A')).toEqual([]);
    upload.stop();
  });

  it('delivers valid neighbors from a rejected batch and retains the original invalid row for the next process', async () => {
    const invalid = teamActivityRpcError(400, { code: 'P0001', message: 'team_request_refused', details: '400', hint: 'invalid_request' });
    const delivered: string[] = [];
    let rejectRow = true;
    const send = vi.fn<TeamActivityTransport['send']>(async (_owner, batch) => {
      const ids = batch.map(row => teamActivityEvent(row, 'device').event_id);
      if (rejectRow && ids.includes('temporarily-invalid')) throw invalid;
      delivered.push(...ids);
    });
    const upload = createTeamActivityUpload({ owner: () => 'A', send, failed: vi.fn() }, () => journal);
    const journal = new ActivityJournal(fixture.sqlite, Date.now, upload);
    const append = (id: string) => journal.append({ event_id: id, kind: 'session.renamed', occurred_at: null, observed_at: Date.now() });
    for (const id of ['first', 'temporarily-invalid', 'unreadable', 'last']) append(id);
    fixture.sqlite.prepare('UPDATE activity_events SET data = ? WHERE event_id = ?').run('malformed', 'unreadable');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(delivered).toEqual(['first', 'last']);
    expect(journal.pendingUpload('A').map(row => row.eventId)).toEqual(['temporarily-invalid', 'unreadable']);
    const calls = send.mock.calls.length;
    upload.connected();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(send).toHaveBeenCalledTimes(calls);
    rejectRow = false;
    append('next');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(delivered).toEqual(['first', 'last', 'next']);
    expect(journal.pendingUpload('A').map(row => row.eventId)).toEqual(['temporarily-invalid', 'unreadable']);
    upload.stop();
    const restarted = createTeamActivityUpload({ owner: () => 'A', send, failed: vi.fn() }, () => journal);
    await restarted.wake();
    expect(delivered).toEqual(['first', 'last', 'next', 'temporarily-invalid']);
    expect(journal.pendingUpload('A').map(row => row.eventId)).toEqual(['unreadable']);
    restarted.stop();
  });

  it('backs off server errors independently of other cloud responses, including a 503 inside a team refusal', async () => {
    const service = teamActivityRpcError(400, { code: 'P0001', message: 'team_request_refused', details: '503', hint: 'dependency_unavailable' });
    const send = vi.fn<TeamActivityTransport['send']>().mockRejectedValueOnce(service)
      .mockRejectedValueOnce(teamActivityRpcError(502, { code: '', message: '', details: '', hint: '' })).mockResolvedValue(undefined);
    const upload = createTeamActivityUpload({ owner: () => 'A', send, failed: vi.fn() }, () => journal);
    const journal = new ActivityJournal(fixture.sqlite, Date.now, upload);
    journal.append({ event_id: 'retry', kind: 'session.turn_recorded', occurred_at: null, observed_at: Date.now() });
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 100; i++) upload.connected();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(3);
    expect(journal.pendingUpload('A')).toEqual([]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(send).toHaveBeenCalledTimes(3);
    upload.stop();
  });
});
