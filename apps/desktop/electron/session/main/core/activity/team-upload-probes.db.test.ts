import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import { ActivityJournal } from './journal';
import { createTeamActivityUpload, teamActivityEvent, teamActivityRpcError } from './team-upload';

let db: Awaited<ReturnType<typeof openFixture>>;
let url: string;
let actor: string;
let journal: ActivityJournal;
let upload: ReturnType<typeof createTeamActivityUpload>;
let requests: string[][];
let delivered: string[];
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const rows: Array<{ event_id: string }> = JSON.parse(Buffer.concat(chunks).toString());
  const ids = rows.map(row => row.event_id);
  requests.push(ids);
  if (req.url === '/A' && ids.some(id => id.startsWith('bad-'))) {
    res.writeHead(400).end(JSON.stringify({ code: 'P0001', message: 'team_request_refused', details: '400', hint: 'invalid_request' }));
  } else {
    delivered.push(...ids);
    res.writeHead(204).end();
  }
});

function start() {
  upload = createTeamActivityUpload({
    owner: () => actor,
    async send(owner, batch) {
      const response = await fetch(url + '/' + owner, { method: 'POST', body: JSON.stringify(batch.map(row => teamActivityEvent(row, 'device'))) });
      if (!response.ok) throw teamActivityRpcError(response.status, await response.json());
    },
    failed: vi.fn(),
  }, () => journal);
  journal = new ActivityJournal(db.sqlite, Date.now, upload);
}
function append(id: string, turn = false) {
  journal.append({ event_id: id, kind: turn ? 'session.turn_recorded' : 'session.renamed', observed_at: Date.now(), occurred_at: null });
}
beforeEach(async () => {
  db = await openFixture('empty');
  actor = 'A';
  requests = [];
  delivered = [];
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  start();
});
afterEach(async () => {
  upload.stop();
  db.close();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

it('isolates one invalid ID once across 100 separate committed turns and retries it on restart', async () => {
  append('bad-one');
  append('first');
  await upload.wake();
  const accepted = ['first'];
  let receipt = Promise.withResolvers<void>();
  const acknowledge = journal.acknowledgeUpload.bind(journal);
  vi.spyOn(journal, 'acknowledgeUpload').mockImplementation((owner, seqs) => {
    acknowledge(owner, seqs);
    receipt.resolve();
  });
  for (let i = 0; i < 100; i++) {
    const id = 'turn-' + i;
    receipt = Promise.withResolvers<void>();
    append(id, true);
    await receipt.promise;
    accepted.push(id);
  }
  expect(requests).toHaveLength(103);
  expect(requests.filter(ids => ids.length === 1 && ids[0] === 'bad-one')).toHaveLength(1);
  expect(delivered).toEqual(accepted);
  expect(journal.pendingUpload(actor).map(row => row.eventId)).toEqual(['bad-one']);
  upload.stop();
  start();
  await upload.wake();
  expect(requests).toHaveLength(104);
  expect(requests.at(-1)).toEqual(['bad-one']);
});

it('bounds a full invalid page, keeps all rows retryable, and paginates past exclusions', async () => {
  const bad = Array.from({ length: 500 }, (_, index) => 'bad-' + index);
  for (const id of bad) append(id);
  await upload.wake();
  const sizes = [500, 250, 125, 62, 31, 15, 7, 3, 1, 2, 1, 1];
  expect(requests.map(ids => ids.length)).toEqual(sizes);
  expect(requests.filter(ids => ids.length === 1).flat()).toEqual(bad.slice(0, 3));
  for (let i = 0; i < 100; i++) upload.connected();
  expect(requests).toHaveLength(12);
  expect(journal.pendingUpload(actor).map(row => row.eventId)).toEqual(bad);
  append('tail');
  expect(journal.pendingUpload(actor, 0, new Set(bad)).map(row => row.eventId)).toEqual(['tail']);
  upload.stop();
  start();
  await upload.wake();
  expect(requests.slice(12).map(ids => ids.length)).toEqual(sizes);
  expect(requests.slice(12).filter(ids => ids.length === 1).flat()).toEqual(bad.slice(0, 3));
});

it('caps split requests for scattered invalid IDs and resumes the remaining work on a new batch', async () => {
  const ids = Array.from({ length: 500 }, (_, i) => (i === 249 || i === 499 ? 'bad-' : 'ok-') + i);
  for (const id of ids) append(id);
  await upload.wake();
  expect(requests).toHaveLength(25);
  expect(requests.filter(batch => batch.length === 1 && batch[0] === 'bad-249')).toHaveLength(1);
  expect(journal.pendingUpload(actor).length).toBeGreaterThan(2);
  append('next');
  await upload.wake();
  expect(delivered).toEqual([...ids.filter(id => id.startsWith('ok-')), 'next']);
  expect(journal.pendingUpload(actor).map(row => row.eventId)).toEqual(['bad-249', 'bad-499']);
});

it('keeps acknowledgement gaps and limits each remembered ID to its owner', async () => {
  for (const id of ['first', 'bad-shared', 'last']) append(id);
  const valid = journal.pendingUpload(actor, 0, new Set(['bad-shared']));
  journal.acknowledgeUpload(actor, valid.map(row => row.seq));
  expect(journal.pendingUpload(actor).map(row => row.eventId)).toEqual(['bad-shared']);
  await upload.wake();
  expect(requests).toEqual([['bad-shared']]);
  db.sqlite.prepare('DELETE FROM activity_events WHERE event_id = ?').run('bad-shared');
  actor = 'B';
  append('bad-shared');
  await upload.wake();
  expect(delivered).toEqual(['bad-shared']);
});
