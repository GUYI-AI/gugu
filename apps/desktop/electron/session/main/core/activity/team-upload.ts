import { createHash } from 'node:crypto';
import { activityEventSchema, type ActivityEvent } from '../../../../foundation/activity-contract';
import type { ActivityJournal } from './journal';

const BATCH_DELAY = 5 * 60_000;
type Pending = ReturnType<ActivityJournal['pendingUpload']>[number];

// A provider-supplied local identifier can exceed the cloud identifier contract.
// Preserve equality without forwarding its contents in that case.
function wireId(id: string): string {
  return /^[A-Za-z0-9._:-]{1,128}$/.test(id) && !id.startsWith('sha256:') ? id : 'sha256:' + createHash('sha256').update(id).digest('hex');
}

export function teamActivityEvent({ data, eventId, agent }: Pending, deviceId: string) {
  let event: ActivityEvent;
  try { event = activityEventSchema.parse(JSON.parse(data)); }
  catch { throw new TeamActivityUploadError('invalid-row', 'Unreadable activity event'); }
  if (event.event_id !== eventId) throw new TeamActivityUploadError('invalid-row', 'Activity ID mismatch');
  const time = new Date(event.occurred_at ?? event.observed_at);
  if (!Number.isFinite(time.getTime())) throw new TeamActivityUploadError('invalid-row', 'Invalid activity timestamp');
  return {
    event_id: wireId(event.event_id), occurred_at: time.toISOString(),
    kind: event.kind, device_id: deviceId, agent_user_id: agent,
    session_id: event.session_id ? wireId(event.session_id) : null,
    detail: {
      status: event.status, detail: event.detail, lifecycle: event.lifecycle,
      project_id: event.project_id && wireId(event.project_id), parent_session_id: event.parent_session_id && wireId(event.parent_session_id),
      spawned_by_session_id: event.spawned_by_session_id && wireId(event.spawned_by_session_id),
      sleep_source: event.sleep_source, sleep_until_at: event.sleep_until_at,
    },
  };
}

export class TeamActivityUploadError extends Error {
  constructor(readonly reason: 'offline' | 'service' | 'refused' | 'invalid-row', message: string) { super(message); }
}

// The team RPC places its own status in PostgreSQL DETAIL. PostgREST can return HTTP 400
// for all P0001 exceptions, including a staging dependency returning 503.
export function teamActivityRpcError(httpStatus: number, error: { code: string; message: string; details: string; hint: string }) {
  const teamRefusal = error.code === 'P0001' && error.message === 'team_request_refused';
  const status = teamRefusal && /^[45]\d{2}$/.test(error.details) ? Number(error.details) : httpStatus;
  const message = `Team activity request failed (${status})`;
  if (status === 0) return new TeamActivityUploadError('offline', message);
  if (status >= 500 || status === 429) return new TeamActivityUploadError('service', message);
  if (teamRefusal && status === 400 && error.hint === 'invalid_request') return new TeamActivityUploadError('invalid-row', message);
  return new TeamActivityUploadError('refused', message);
}

export interface TeamActivityTransport {
  owner(): string | null;
  send(owner: string, batch: Pending[]): Promise<void>;
  failed(error: unknown): void;
}

const SERVICE_RETRY_DELAYS = [5_000, 30_000, BATCH_DELAY];
const MAX_NEW_INVALID_ROWS = 3;
const MAX_SPLIT_PROBES = 24;
const validationLimit = () => new TeamActivityUploadError('refused', 'Team activity validation limit reached for this batch');

export function createTeamActivityUpload(transport: TeamActivityTransport, journal: () => ActivityJournal | null) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Keep the journal durable. Only this process skips a row it isolated for this particular account.
  const invalidByOwner = new Map<string, Set<string>>();
  let serviceAttempt = 0;
  let running = false;
  let requested = false;
  let stopped = false;
  let retryOnConnection = false;

  function current(owner: string, source: ActivityJournal) {
    return !stopped && journal() === source && transport.owner() === owner;
  }

  async function drain(owner: string, source: ActivityJournal, budget: { probes: number; confirmed: number }) {
    const excluded = invalidByOwner.get(owner) ?? new Set<string>();

    async function send(batch: Pending[], probe = false): Promise<void> {
      if (!current(owner, source)) return;
      if (probe) {
        if (budget.probes >= MAX_SPLIT_PROBES) throw validationLimit();
        budget.probes++;
      }
      try {
        await transport.send(owner, batch);
      } catch (error) {
        if (!(error instanceof TeamActivityUploadError) || error.reason !== 'invalid-row') throw error;
        if (batch.length === 1) {
          excluded.add(batch[0]!.eventId);
          invalidByOwner.set(owner, excluded);
          transport.failed(error);
          if (++budget.confirmed >= MAX_NEW_INVALID_ROWS) throw validationLimit();
          return;
        }
        const middle = Math.floor(batch.length / 2);
        await send(batch.slice(0, middle), true);
        await send(batch.slice(middle), true);
        return;
      }
      if (!stopped && journal() === source) source.acknowledgeUpload(owner, batch.map(row => row.seq));
    }

    let after = 0;
    while (current(owner, source)) {
      const batch = source.pendingUpload(owner, after, excluded);
      if (!batch.length) break;
      await send(batch);
      after = batch[batch.length - 1]!.seq;
    }
  }

  function schedule(delay: number, action: () => void) {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; action(); }, delay);
    timer.unref();
  }

  async function flush() {
    requested = true;
    if (running || stopped) return;
    clearTimeout(timer);
    timer = undefined;
    running = true;
    const budget = { probes: 0, confirmed: 0 };
    try {
      while (requested && !stopped) {
        requested = false;
        retryOnConnection = false;
        const owner = transport.owner(), source = journal();
        if (!owner || !source) break;
        await drain(owner, source, budget);
      }
    } catch (error) {
      if (error instanceof TeamActivityUploadError) {
        retryOnConnection = error.reason === 'offline';
        if (!stopped && error.reason === 'service') {
          const delay = SERVICE_RETRY_DELAYS[Math.min(serviceAttempt++, SERVICE_RETRY_DELAYS.length - 1)]!;
          schedule(delay, () => { void flush(); });
        }
      }
      transport.failed(error);
    } finally {
      running = false;
      if (requested && !stopped) queueMicrotask(() => { void flush(); });
    }
  }
  function wake() {
    serviceAttempt = 0;
    if (!stopped) return flush();
  }
  return {
    owner: transport.owner,
    queued(kind: ActivityEvent['kind']) {
      if (stopped) return;
      // A journal append may be part of an outer synchronous SQLite transaction.
      if (kind === 'session.turn_recorded') { queueMicrotask(wake); return; }
      if (!timer) schedule(BATCH_DELAY, wake);
    },
    wake,
    connected() { if (retryOnConnection && !running) wake(); },
    stop() { stopped = true; clearTimeout(timer); },
  };
}
