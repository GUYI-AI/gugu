import Database from 'better-sqlite3';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { identityKeys, withJournalOutcome, type RecordEntry, type SessionRecordResume } from '@gugu/session-core/session-record';
import { sameTurnKeys } from '@gugu/session-core/session-record/runtime-turn';
import {
  DISPLAY_PAGE_TURNS, type DisplayHead, type DisplayStore, type DisplayTurn,
} from '@gugu/session-core/session-record/display-contract';
import { outlineEntryOfTurn } from '@shared/core/sessions/session-outline';
import { currentJournalHead, JournalReader } from './display-journal-reader';
import type { openDisplayStore } from './display-store';
import { DISPLAY_JOURNAL_STAGING, JOURNAL_FRONTIER, MATCH_JOURNAL, MERGE_JOURNAL, PREPARE_JOURNAL_EFFECTS } from './display-journal-schema';

type JournalWindow = { head: DisplayHead; turns: readonly DisplayTurn[] | null; reset: boolean };
type Target = { position: number; turnId: string; body: string };
const digestOf = (body: string) => createHash('sha256').update(body).digest('hex');

/** Original bodies stay in the provider's segments. Journal additions and revisions are materialized one at a time. */
export class DisplayJournal {
  readonly store: DisplayStore;
  private readonly db: Database.Database;
  private readonly upsert: Database.Statement;
  private readonly body: Database.Statement;
  private window?: Omit<JournalWindow, 'reset'>;

  constructor(directory: string, private readonly native: Awaited<ReturnType<typeof openDisplayStore>>) {
    this.db = new Database(join(directory, 'directory.sqlite'), { fileMustExist: true });
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('temp_store = FILE');
    this.db.exec(DISPLAY_JOURNAL_STAGING);
    this.store = new JournalReader(this.db, native).store();
    this.body = this.db.prepare('INSERT OR IGNORE INTO journal_body VALUES (?, ?, ?, ?)');
    this.upsert = this.db.prepare(`
      INSERT INTO journal_input (key, turnId, startedAt, referenceId, recorded, keys, digest) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET startedAt = excluded.startedAt, referenceId = excluded.referenceId,
        turnId = excluded.turnId, recorded = excluded.recorded, keys = excluded.keys, digest = excluded.digest
      WHERE journal_input.digest <> excluded.digest OR journal_input.recorded <> excluded.recorded
    `);
  }

  entries(entries: readonly RecordEntry[]): void {
    this.db.transaction(() => {
      let changed = false;
      for (const entry of entries) {
        const turn = entry.committed;
        if (!turn) continue;
        const row = projectDisplayTurn({ turn, start: null, images: [], published: { metaSeq: 0, orderSeq: 0, touchedSeq: 0, items: [] } });
        const body = JSON.stringify(row);
        const digest = digestOf(body);
        this.body.run(digest, body, row.outline ? JSON.stringify(row.outline) : null, JSON.stringify(row.identities ?? []));
        const result = this.upsert.run(entry.key, turn.id, turn.startedAt ?? null, turn.referenceId ?? null, Number(entry.recorded === true),
          JSON.stringify(sameTurnKeys(turn)), digest);
        changed ||= result.changes > 0;
      }
      if (changed) this.db.prepare('UPDATE journal_state SET revision = revision + 1').run();
    })();
  }

  resume(): SessionRecordResume | undefined {
    const row = this.db.prepare<[], { resume: string | null }>('SELECT resume FROM journal_state').get();
    return row?.resume ? JSON.parse(row.resume) as SessionRecordResume : undefined;
  }

  needsMerge(): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM journal_head UNION ALL SELECT 1 FROM journal_input LIMIT 1').get());
  }

  reset(): void {
    this.db.transaction(() => {
      const removed = this.db.prepare('DELETE FROM journal_input').run().changes;
      this.db.prepare('UPDATE journal_state SET revision = revision + 1, resume = NULL WHERE resume IS NOT NULL OR ?').run(removed);
    })();
  }

  async refresh(native: DisplayHead, resume?: SessionRecordResume | null): Promise<JournalWindow> {
    const raw = this.db.prepare<[], { lineage: number }>('SELECT lineage FROM head').get();
    if (!raw) throw new Error('The provider display directory has no committed head');
    const scope = { lineage: raw.lineage };
    const prior = currentJournalHead(this.db);
    const { revision } = this.db.prepare<[], { revision: number }>('SELECT revision FROM journal_state').get()!;
    if (!prior && !native.state.joinedNativeTurns && !this.needsMerge()) {
      this.saveResume(resume);
      return { ...(this.window = { head: native, turns: null }), reset: false };
    }
    let reset = false;
    if (prior?.nativeGeneration !== native.generation || prior.revision !== revision) {
      this.db.transaction(() => {
        this.db.exec(`
          DELETE FROM journal_target; DELETE FROM journal_patch; DELETE FROM journal_frontier;
          DELETE FROM journal_effect; DELETE FROM journal_changed_turn;
        `);
        this.db.prepare(MATCH_JOURNAL).run(scope);
        this.db.prepare(JOURNAL_FRONTIER).run(scope);
        this.db.exec(PREPARE_JOURNAL_EFFECTS);
      })();
      await this.patchRecordedOutcomes();
      reset = this.db.transaction(() => this.publish(native, scope, revision, prior, resume))();
    } else {
      this.saveResume(resume);
      if (this.window) return { ...this.window, reset: false };
    }
    const head = await this.store.head();
    const { turns } = await this.store.readPage({ limit: DISPLAY_PAGE_TURNS });
    return { ...(this.window = { head: head!, turns }), reset };
  }

  private async patchRecordedOutcomes(): Promise<void> {
    const next = this.db.prepare<[number], Target>(`
      SELECT r.position, r.turnId, b.body FROM journal_target r JOIN journal_input j USING(position)
      JOIN journal_body b ON b.digest = j.digest
      JOIN journal_changed_turn c ON c.turnId = r.turnId WHERE r.position > ? ORDER BY r.position LIMIT 1
    `);
    const prior = this.db.prepare<[string], { body: string }>('SELECT body FROM journal_patch WHERE turnId = ?');
    const write = this.db.prepare('INSERT OR REPLACE INTO journal_patch VALUES (?, ?, ?, ?)');
    let position = 0;
    for (;;) {
      const target = next.get(position);
      if (!target) return;
      position = target.position;
      const patched = prior.get(target.turnId);
      const row = patched ? JSON.parse(patched.body) as DisplayTurn : await this.native.withReadLease(async () => {
        const found = await this.native.locate({ kind: 'turn', value: target.turnId });
        return found && this.native.readTurn(found);
      });
      if (!row) throw new Error('A journal outcome points at a missing provider turn');
      const journal = JSON.parse(target.body) as DisplayTurn;
      const revision = projectDisplayTurn({ ...row, turn: withJournalOutcome(row.turn, journal.turn) });
      const body = JSON.stringify(revision);
      write.run(target.turnId, body, revision.outline ? JSON.stringify(revision.outline) : null, digestOf(body));
    }
  }

  private publish(native: DisplayHead, scope: { lineage: number }, revision: number,
    prior: ReturnType<typeof currentJournalHead>, resume?: SessionRecordResume | null): boolean {
    const previous = prior && JSON.parse(prior.json) as DisplayHead;
    if (previous) {
      // Materialize only small revision keys for the comparison. The published revision bodies never enter JS here.
      this.db.exec(`
        CREATE TEMP TABLE previous_journal_order AS
        SELECT seq, turnId, digest
        FROM journal_display;
      `);
    }
    this.db.prepare('DELETE FROM journal_display').run();
    const sort = Boolean(this.db.prepare('SELECT 1 FROM journal_target WHERE turnId IS NULL LIMIT 1').get());
    const last = this.db.prepare<{ lineage: number }, { seq: number }>(
      'SELECT seq FROM turns WHERE lineage = @lineage ORDER BY seq DESC LIMIT 1',
    ).get(scope)?.seq ?? -1;
    this.db.prepare(MERGE_JOURNAL).run({ ...scope, sort: Number(sort), afterLast: last + 1 });
    this.db.exec(`
      INSERT OR IGNORE INTO journal_display_identity
      SELECT json_extract(i.value, '$.kind'), json_quote(json_extract(i.value, '$.value')), j.seq
      FROM journal_display j LEFT JOIN journal_body b ON b.digest = j.journalDigest
      JOIN json_each(coalesce(b.identities, json_extract(j.body, '$.identities'))) i
      UNION ALL
      SELECT i.kind, i.value, j.seq FROM journal_display j JOIN identities i ON i.turnId = j.turnId
      JOIN head h ON h.lineage = i.lineage
      WHERE j.body IS NULL AND i.kind <> 'journal-match';
    `);
    const turnCount = this.db.prepare<[], { count: number }>('SELECT count(*) AS count FROM journal_display').get()!.count;
    const reordered = previous !== undefined && (prior!.nativeGeneration !== native.generation && previous.source.path !== native.source.path
      || Boolean(this.db.prepare<[number]>(`
        SELECT 1 FROM previous_journal_order p LEFT JOIN journal_display j USING (seq)
        WHERE j.turnId IS NOT p.turnId OR (p.seq < ? AND j.digest IS NOT p.digest) LIMIT 1
      `).get(Math.max(0, turnCount - DISPLAY_PAGE_TURNS))));
    if (previous) this.db.exec('DROP TABLE previous_journal_order');
    const lastView = previous ?? this.window?.head;
    const reset = reordered || this.window?.turns === null;
    const nativeEpoch = lastView?.epoch.split(':journal:')[0];
    const head = { ...native, turnCount, generation: Math.max(native.generation, (lastView?.generation ?? -1) + 1),
      epoch: reset ? `${native.epoch}:journal:${randomUUID()}` : nativeEpoch === native.epoch ? lastView!.epoch : native.epoch };
    this.db.prepare('INSERT OR REPLACE INTO journal_head VALUES (1, ?, ?, ?)').run(native.generation, revision, JSON.stringify(head));
    this.db.exec('DELETE FROM journal_applied_outcome; INSERT INTO journal_applied_outcome SELECT * FROM journal_effect;');
    this.db.exec(`
      DELETE FROM journal_body AS b
      WHERE NOT EXISTS (SELECT 1 FROM journal_input i WHERE i.digest = b.digest)
        AND NOT EXISTS (SELECT 1 FROM journal_display d WHERE d.journalDigest = b.digest);
    `);
    this.saveResume(resume);
    return reset;
  }

  private saveResume(resume: SessionRecordResume | null | undefined): void {
    if (resume === undefined) return;
    const json = resume === null ? null : JSON.stringify(resume);
    this.db.prepare('UPDATE journal_state SET resume = ? WHERE resume IS NOT ?').run(json, json);
  }
}

export function projectDisplayTurn(row: DisplayTurn): DisplayTurn {
  const identities: NonNullable<DisplayTurn['identities']>[number][] = [...identityKeys(row.turn)].map(value => ({ kind: 'item', value }));
  const visit = (items: typeof row.turn.items) => { for (const item of items) {
    identities.push({ kind: 'item', value: item.id });
    if (item.kind === 'message' && item.role === 'user' && item.revertAnchor) {
      identities.push({ kind: 'nativeMessage', value: item.revertAnchor });
    }
    if (item.kind === 'tool-group') visit(item.children);
  } };
  visit(row.turn.items);
  return { ...row, identities, outline: outlineEntryOfTurn(row.turn, row.nativePromptItems) };
}
