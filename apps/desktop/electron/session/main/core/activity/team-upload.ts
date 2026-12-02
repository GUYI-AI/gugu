import { createHash } from 'node:crypto';
import type { ActivityEvent } from '@shared/core/activity';
import type { ActivityJournal } from './journal';

const BATCH_DELAY = 5 * 60_000;
type Pending = ReturnType<ActivityJournal['pendingUpload']>[number];

// A provider-supplied local identifier can exceed the cloud identifier contract.
// Preserve equality without forwarding its contents in that case.
function wireId(id: string): string {
  return /^[A-Za-z0-9._:-]{1,128}$/.test(id) && !id.startsWith('sha256:') ? id : 'sha256:' + createHash('sha256').update(id).digest('hex');
}

export function teamActivityEvent({ event, agent }: Pending, deviceId: string) {
  return {
    event_id: wireId(event.event_id), occurred_at: new Date(event.occurred_at ?? event.observed_at).toISOString(),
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

export interface TeamActivityTransport {
  owner(): string | null;
  send(owner: string, batch: Pending[]): Promise<void>;
  failed(error: unknown): void;
}

export function createTeamActivityUpload(transport: TeamActivityTransport, journal: () => ActivityJournal | null) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let requested = false;
  let stopped = false;
  let retryOnConnection = false;

  async function flush() {
    requested = true;
    if (running || stopped) return;
    running = true;
    try {
      while (requested && !stopped) {
        requested = false;
        const owner = transport.owner(), source = journal();
        if (!owner || !source) break;
        const batch = source.pendingUpload(owner);
        if (!batch.length) break;
        retryOnConnection = false;
        await transport.send(owner, batch);
        if (stopped || source !== journal()) break;
        source.acknowledgeUpload(owner, batch[batch.length - 1]!.seq);
        requested = true;
      }
    } catch (error) {
      retryOnConnection = true;
      transport.failed(error);
    } finally {
      running = false;
      if (requested && !stopped) queueMicrotask(wake);
    }
  }
  function wake() {
    clearTimeout(timer);
    timer = undefined;
    if (!stopped) void flush();
  }
  return {
    owner: transport.owner,
    queued(kind: ActivityEvent['kind']) {
      // A journal append may be part of an outer synchronous SQLite transaction.
      if (kind === 'session.turn_recorded') { queueMicrotask(wake); return; }
      if (!timer) { timer = setTimeout(wake, BATCH_DELAY); timer.unref?.(); }
    },
    wake,
    connected() { if (retryOnConnection && !running) wake(); },
    stop() { stopped = true; clearTimeout(timer); },
  };
}
