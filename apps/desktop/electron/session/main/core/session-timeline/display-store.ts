import Database from 'better-sqlite3';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { sameTurnKeys } from '@gugu/session-core/session-record/runtime-turn';
import type { Settlement } from '@gugu/session-core/session-record/contract';
import {
  DISPLAY_DIRECTORY_FORMAT,
  DISPLAY_HEAD_MAX_BYTES,
  DISPLAY_PAGE_TURNS,
  DISPLAY_SEGMENT_FORMAT,
  type DisplayCommit,
  type DisplayHead,
  type DisplayIdentity,
  type DisplayLocation,
  type DisplayOutlineEntry,
  type DisplayOutlinePage,
  type DisplayPage,
  type DisplaySegment,
  type DisplaySegmentWrite,
  type DisplayStore,
  type DisplayTurn,
} from '@gugu/session-core/session-record/display-contract';
import { DisplayDirectoryIndex, pageLimit } from './display-directory-index';
import { DISPLAY_DIRECTORY_SCHEMA } from './display-directory-schema';
import { acquireDisplayReadLease, assertDisplaySessionId, initializeDisplayLease, withDisplayReadLease,
  type DisplayLeaseSession } from './display-lease';
import { DisplaySegmentReadError, readDisplayTurns, requireDisplaySegmentFormat, syncDisplayDirectory, writeDisplaySegment, type StoredTurn, type WrittenSegment } from './display-segment-disk';

export { DisplaySegmentReadError } from './display-segment-disk';

const PAGE_LIMIT = 256;
type HeadPointer = { lineage: number; generation: number };
type StoredHead = HeadPointer & { json: string | null };
const READ_HEAD = `
  SELECT lineage, generation,
    CASE WHEN length(CAST(json AS BLOB)) <= ${DISPLAY_HEAD_MAX_BYTES} THEN json END AS json
  FROM head WHERE id = 1
`;
type PositionQuery = { lineage: number; before: number | null; after: number | null; limit: number };
type PositionOrder = 'ASC' | 'DESC';

// Values come from indexed keys; even a very old page does not read all earlier rows into JS.
const TURN_POSITIONS = `
  SELECT v.generation, v.segment, v.turnId, v.seq, v.offset, v.bytes, v.sha256, s.file
  FROM turns t
  JOIN turn_versions v ON (v.generation, v.segment, v.turnId) = (t.generation, t.segment, t.turnId)
  JOIN segments s ON (s.generation, s.number) = (t.generation, t.segment)
`;

export function sessionDisplayDirectory(userData: string, sessionId: string): string {
  assertDisplaySessionId(sessionId);
  return join(userData, 'session-display', sessionId);
}

export type DisplayRecovery = (failure: DisplaySegmentReadError) => Promise<void>;
type ReplacementPosition = Pick<DisplaySegmentReadError, 'segment' | 'generation' | 'upgrade'>;

export async function openDisplayStore(userData: string, sessionId: string,
  options?: { readonly?: true; existing?: true; recovery?: DisplayRecovery; maintenance?: () => void }): Promise<SqliteDisplayStore> {
  const directory = sessionDisplayDirectory(userData, sessionId);
  const session = { userData, sessionId };
  const readonly = options?.readonly ?? false;
  const fileMustExist = readonly || options?.existing === true;
  const open = async () => {
    if (!fileMustExist) await mkdir(directory, { recursive: true, mode: 0o700 });
    const db = new Database(join(directory, 'directory.sqlite'), { readonly, fileMustExist });
    try {
      if (!readonly) {
        if (!db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) db.pragma('auto_vacuum = INCREMENTAL');
        db.pragma('journal_mode = WAL');
        db.pragma('synchronous = FULL');
        db.pragma('foreign_keys = ON');
        db.pragma('temp_store = FILE');
        db.exec(DISPLAY_DIRECTORY_SCHEMA);
      }
      return new SqliteDisplayStore(db, directory, session, join(userData, 'session-timeline-archive', `${sessionId}.json`),
        options?.recovery, options?.maintenance);
    } catch (error) {
      db.close();
      throw error;
    }
  };
  if (readonly) return open();
  await initializeDisplayLease(session);
  return withDisplayReadLease(session, open);
}

class SqliteDisplayStore implements DisplayStore {
  readonly index: DisplayDirectoryIndex;
  private readonly headRow: Database.Statement<[], StoredHead>;
  private readonly headPointer: Database.Statement<[], HeadPointer>;
  private indexedHead?: { generation: number; valid: boolean };
  private committing = false;
  private resetFrom: number | null | undefined;

  constructor(private readonly db: Database.Database, private readonly directory: string,
    private readonly session: DisplayLeaseSession, private readonly legacy: string,
    private readonly recovery?: DisplayRecovery, private readonly maintenance?: () => void) {
    this.headRow = db.prepare(READ_HEAD);
    this.headPointer = db.prepare('SELECT lineage, generation FROM head WHERE id = 1');
    this.index = new DisplayDirectoryIndex(db, () => this.indexLineage(), () => this.requireIdle());
  }

  acquireReadLease(): Promise<() => void> {
    return acquireDisplayReadLease(this.session);
  }

  withReadLease<T>(work: () => Promise<T>): Promise<T> {
    return withDisplayReadLease(this.session, work);
  }

  private requireIdle(): void {
    if (this.committing) throw new Error('A display directory commit is already in progress');
  }

  private stored(): StoredHead | undefined {
    return this.headRow.get();
  }

  private visible(row = this.stored()) {
    if (this.resetFrom !== undefined || !row) return null;
    const head = decodeHead(row);
    this.indexedHead = { generation: row.generation, valid: head !== null };
    return head ? { head, row } : null;
  }

  private indexLineage(): number | null {
    if (this.resetFrom !== undefined) return null;
    const pointer = this.headPointer.get();
    if (!pointer) return null;
    if (this.indexedHead?.generation !== pointer.generation) return this.visible()?.row.lineage ?? null;
    return this.indexedHead.valid ? pointer.lineage : null;
  }

  async head(): Promise<DisplayHead | null> { return this.visible()?.head ?? null; }

  readSettlements(): { lineage: number | null; settlements: readonly Settlement[] } {
    // A publication may be writing its files; this reads only committed tables.
    // The partial index visits only rows carrying settlements. Keep the lineage and
    // physical-version join in one SQLite snapshot; retired versions cannot reappear.
    return this.db.transaction(() => {
      const lineage = this.indexLineage();
      if (lineage === null) return { lineage, settlements: [] };
      const rows = this.db.prepare<[number], { json: string }>(`
        SELECT json_extract(r.projection, '$.settlements') AS json
        FROM display_repair_rows r INDEXED BY display_repair_settlements
        CROSS JOIN turns t
        WHERE json_array_length(r.projection, '$.settlements') > 0
          AND (t.generation, t.segment, t.seq) = (r.generation, r.segment, r.seq)
          AND t.lineage = ?
        ORDER BY t.seq
      `).all(lineage);
      return { lineage, settlements: rows.flatMap(row => JSON.parse(row.json) as Settlement[]) };
    })();
  }

  async reset(): Promise<void> {
    this.requireIdle();
    this.index.discard();
    // Readers keep the previous complete directory until a replacement with a new lineage commits.
    this.resetFrom = this.stored()?.generation ?? null;
  }

  async close(): Promise<void> {
    this.requireIdle();
    this.db.close();
  }

  async finishLegacyUpgrade(): Promise<void> {
    this.requireIdle();
    const visible = this.visible();
    if (!visible) throw new Error('Cannot remove the legacy display before committing its replacement');
    // A source waiting for its first complete record can publish an empty head. It has
    // not replaced the readable native history represented by the previous file.
    if (!visible.head.resume || visible.head.sourceBytes === 0 || visible.head.turnCount === 0) return;
    // The caller certifies that the initial record read finished; intermediate checkpoints retain the old file.
    await rm(this.legacy, { force: true });
  }

  async commit(input: DisplayCommit): Promise<DisplayHead> {
    this.requireIdle();
    this.committing = true;
    try {
      return await this.withReadLease(() => this.publishCommit(input));
    } catch (error) {
      // Files already renamed have unique names and can never be seen without a committed directory row.
      this.index.discard();
      throw error;
    } finally {
      this.committing = false;
      this.maintenance?.();
    }
  }

  private async publishCommit(input: DisplayCommit): Promise<DisplayHead> {
    const stored = this.stored();
    const visible = this.visible(stored);
    const previous = stored?.generation ?? null;
    if ((visible?.head.generation ?? null) !== input.expectedGeneration ||
      (this.resetFrom !== undefined && this.resetFrom !== previous)) {
      throw new Error('The display directory generation has changed');
    }
    const generation = (previous ?? 0) + 1;
    const lineage = visible?.row.lineage ?? generation;
    const head: DisplayHead = { ...input.head, format: DISPLAY_DIRECTORY_FORMAT, generation };
    const json = boundedJson(head);
    const damaged = this.checkWrites(input, visible?.head ?? null, lineage);
    const written: WrittenSegment[] = [];
    for (const segment of input.segments) {
      written.push(await writeDisplaySegment(this.directory, generation, segment, damaged ?? undefined));
    }
    if (written.length) await syncDisplayDirectory(this.directory);

    this.db.transaction(() => {
      if ((this.headPointer.get()?.generation ?? null) !== previous) throw new Error('The display directory generation has changed');
      this.publish(input, written, head, lineage, damaged);
      if (damaged) this.index.discard();
      else this.index.publish(lineage);
      this.db.prepare(`
        INSERT INTO head VALUES (1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET lineage = excluded.lineage, generation = excluded.generation, json = excluded.json
      `).run(lineage, generation, json);
    }).immediate();
    this.resetFrom = undefined;
    return head;
  }

  private checkWrites(input: DisplayCommit, previous: DisplayHead | null, lineage: number): DisplaySegment | null {
    if (input.upgradeSegment !== undefined) {
      const previousSegment = this.checkRepair(input, previous, lineage, input.upgradeSegment);
      requireDisplaySegmentFormat(previousSegment.format);
      if (previousSegment.format === DISPLAY_SEGMENT_FORMAT) throw new Error('Display segment is already in the current format');
      return previousSegment;
    }
    if (input.repairSegment !== undefined) return this.checkRepair(input, previous, lineage, input.repairSegment);
    if (input.segments.filter(segment => !segment.sealed).length > 1) {
      throw new Error('A display commit can publish only one current segment');
    }
    const numbers = new Set<number>();
    for (const segment of input.segments) {
      if (!Number.isSafeInteger(segment.number) || segment.number < 0 || numbers.has(segment.number)) {
        throw new Error('Invalid display segment number');
      }
      numbers.add(segment.number);
      if (this.segment(lineage, segment.number)?.sealed) throw new Error('A sealed display segment is immutable');
      if (segment.sealed === (segment.number === input.head.currentSegment)) {
        throw new Error('Display segment does not match the head current segment');
      }
      boundedJson(segment.from);
      boundedJson(segment.to);
    }
    return null;
  }

  private checkRepair(input: DisplayCommit, previous: DisplayHead | null, lineage: number, number: number): DisplaySegment {
    const [replacement] = input.segments;
    const original = input.upgradeSegment !== undefined && input.upgradeGeneration !== undefined
      ? this.segmentVersion(input.upgradeGeneration, number) : this.segment(lineage, number);
    if (!previous || !original || input.segments.length !== 1 || replacement.number !== original.number) {
      throw new Error('A display repair must replace exactly one referenced segment');
    }
    if (!isDeepStrictEqual(previous, JSON.parse(JSON.stringify({ ...input.head, format: DISPLAY_DIRECTORY_FORMAT, generation: previous.generation })))
      || replacement.sealed !== original.sealed || !isDeepStrictEqual(replacement.from, original.from)
      || !isDeepStrictEqual(replacement.to, original.to)) {
      throw new Error('A display repair cannot advance the source or change the segment range');
    }
    const rows = this.db.prepare<[number, number], Pick<DisplayLocation, 'turnId' | 'seq'>>(
      'SELECT turnId, seq FROM turn_versions WHERE generation = ? AND segment = ? ORDER BY seq',
    ).iterate(original.generation, original.number);
    const turns = [...replacement.turns].sort((a, b) => a.turn.seq - b.turn.seq);
    let index = 0;
    for (const row of rows) {
      const entry = turns[index++]?.turn;
      if (row.turnId !== entry?.id || row.seq !== entry.seq) throw new Error('A display repair changed turn identities');
    }
    if (index !== turns.length) throw new Error('A display repair changed the turn count');
    return original;
  }

  private publish(input: DisplayCommit, written: readonly WrittenSegment[], head: DisplayHead, lineage: number, damaged: DisplaySegment | null): void {
    const currentRepair = damaged && this.segment(lineage, damaged.number)?.generation === damaged.generation;
    const insertSegment = this.db.prepare('INSERT INTO segments VALUES (?, ?, ?, ?)');
    const indexSegment = this.db.prepare(`
      INSERT INTO segment_heads VALUES (?, ?, ?)
      ON CONFLICT(lineage, number) DO UPDATE SET generation = excluded.generation
    `);
    const insertVersion = this.db.prepare(`
      INSERT INTO turn_versions (generation, segment, turnId, seq, offset, bytes, sha256)
      VALUES (@generation, @segment, @turnId, @seq, @offset, @bytes, @sha256)
    `);
    const insertProjection = this.db.prepare('INSERT INTO display_repair_rows VALUES (?, ?, ?, ?)');
    const replaceTurns = this.db.prepare(`
      DELETE FROM turns INDEXED BY turns_by_segment WHERE lineage = ? AND segment = ?
      AND NOT EXISTS (SELECT 1 FROM turn_versions v
        WHERE v.generation = ? AND v.segment = ? AND v.turnId = turns.turnId)
    `);
    for (const [index, { segment, rows }] of written.entries()) {
      insertSegment.run(segment.generation, segment.number, segment.file, JSON.stringify(segment));
      if (!damaged || currentRepair) indexSegment.run(lineage, segment.number, segment.generation);
      for (const row of rows) insertVersion.run(row);
      for (const row of input.segments[index].turns) {
        insertProjection.run(segment.generation, segment.number, row.turn.seq, JSON.stringify({ ...row, turn: { ...row.turn, items: [] } }));
      }
      if (damaged) {
        this.recordRepair(damaged, segment);
        if (currentRepair) this.db.prepare('UPDATE turns SET generation = ? WHERE lineage = ? AND segment = ?')
          .run(segment.generation, lineage, segment.number);
      } else {
        replaceTurns.run(lineage, segment.number, segment.generation, segment.number);
      }
    }
    if (!damaged) {
      // A later version in the current segment wins independent of the input segment order.
      const ordered = [...input.segments].sort((a, b) => Number(b.sealed) - Number(a.sealed));
      const positions = new Map(written.map(({ segment, rows }) => [segment.number, rows]));
      for (const segment of ordered) this.publishTurns(lineage, head.generation, segment, positions.get(segment.number)!);
    }
    if (head.currentSegment !== null && this.segment(lineage, head.currentSegment)?.sealed !== false) {
      throw new Error('The display head points at a missing or sealed current segment');
    }
  }

  private recordRepair(original: DisplaySegment, replacement: DisplaySegment): void {
    // Pinned pages resolve aliases through the replacement's own byte positions and checksums.
    this.db.prepare('UPDATE display_repairs SET replacement = ? WHERE replacement = ? AND segment = ?')
      .run(replacement.generation, original.generation, original.number);
    this.db.prepare('INSERT INTO display_repairs VALUES (?, ?, ?)')
      .run(original.generation, original.number, replacement.generation);
  }

  repairTarget(failure: ReplacementPosition): { segment: DisplaySegment; head: DisplayHead } | null {
    const visible = this.visible();
    if (!visible) return null;
    if (this.repairedFile(failure)) return null;
    // A scan pins old row positions while the current lineage may be replaced. A
    // healthy old-format segment can still be converted without reviving its turns.
    const segment = failure.upgrade ? this.segmentVersion(failure.generation, failure.segment)
      : this.segment(visible.row.lineage, failure.segment);
    if (!segment || segment.generation !== failure.generation) return null;
    return { head: visible.head, segment };
  }

  repairRows(segment: DisplaySegment): readonly DisplayTurn[] {
    return this.db.prepare<[number, number], { projection: string }>(
      'SELECT projection FROM display_repair_rows WHERE generation = ? AND segment = ? ORDER BY seq',
    ).all(segment.generation, segment.number).map(({ projection }) => JSON.parse(projection) as DisplayTurn);
  }

  readLegacySegment(segment: DisplaySegment): Promise<readonly DisplayTurn[]> {
    const rows = this.db.prepare<[number, number], StoredTurn>(`
      SELECT v.*, s.file FROM turn_versions v
      JOIN segments s ON (s.generation, s.number) = (v.generation, v.segment)
      WHERE v.generation = ? AND v.segment = ? ORDER BY v.seq
    `).all(segment.generation, segment.number);
    return readDisplayTurns(this.directory, rows, segment.format);
  }

  repairedFile(failure: ReplacementPosition): string | undefined {
    return this.db.prepare<[number, number, number | null], { file: string }>(`
      SELECT s.file FROM display_repairs r JOIN segments s ON s.generation = r.replacement AND s.number = r.segment
      WHERE r.generation = ? AND r.segment = ?
      AND json_extract(s.json, '$.format') = COALESCE(?, json_extract(s.json, '$.format'))
    `).get(failure.generation, failure.segment, failure.upgrade ? DISPLAY_SEGMENT_FORMAT : null)?.file;
  }

  private replacementRow(row: StoredTurn): StoredTurn | undefined {
    return this.db.prepare<[number, number, string, number], StoredTurn>(`
      SELECT v.*, s.file FROM display_repairs r
      JOIN turn_versions v ON (v.generation, v.segment) = (r.replacement, r.segment)
      JOIN segments s ON (s.generation, s.number) = (v.generation, v.segment)
      WHERE r.generation = ? AND r.segment = ? AND v.turnId = ? AND v.seq = ?
    `).get(row.generation, row.segment, row.turnId, row.seq);
  }

  private async currentRows(rows: readonly StoredTurn[]): Promise<readonly StoredTurn[]> {
    const formats = new Map<string, number>();
    const statement = this.db.prepare<[number, number], { format: number }>(
      "SELECT json_extract(json, '$.format') AS format FROM segments WHERE generation = ? AND number = ?",
    );
    const formatAt = (row: StoredTurn) => {
      const key = `${row.generation}:${row.segment}`;
      const known = formats.get(key);
      if (known !== undefined) return known;
      const format = statement.get(row.generation, row.segment)?.format;
      if (format === undefined) throw new Error('Display segment format is missing');
      requireDisplaySegmentFormat(format);
      formats.set(key, format);
      return format;
    };
    const resolved: StoredTurn[] = [];
    for (const row of rows) {
      if (formatAt(row) === DISPLAY_SEGMENT_FORMAT) { resolved.push(row); continue; }
      const prior = this.replacementRow(row) ?? row;
      if (formatAt(prior) === DISPLAY_SEGMENT_FORMAT) { resolved.push(prior); continue; }
      const failure = new DisplaySegmentReadError(prior.segment, prior.generation, new Error('Display segment requires an upgrade'), true);
      await this.recovery?.(failure);
      const replacement = this.replacementRow(row);
      if (!replacement || formatAt(replacement) !== DISPLAY_SEGMENT_FORMAT) throw failure;
      resolved.push(replacement);
    }
    return resolved;
  }

  async readStoredTurns(rows: readonly StoredTurn[]): Promise<DisplayTurn[]> {
    return readDisplayTurns(this.directory, await this.currentRows(rows), DISPLAY_SEGMENT_FORMAT, async (failure, row) => {
      const repaired = this.replacementRow(row);
      if (repaired) return repaired;
      await this.recovery?.(failure);
      return this.replacementRow(row);
    });
  }

  private publishTurns(lineage: number, generation: number, segment: DisplaySegmentWrite, rows: readonly StoredTurn[]): void {
    const hashes = new Map(rows.map(row => [row.turnId, row.sha256]));
    const previous = new Map(this.db.prepare<[number, string], { turnId: string; seq: number; sha256: string }>(`
      SELECT t.turnId, t.seq, v.sha256 FROM turns t JOIN turn_versions v
        ON (v.generation, v.segment, v.turnId) = (t.generation, t.segment, t.turnId)
      WHERE t.lineage = ? AND t.turnId IN (SELECT value FROM json_each(?))
    `).all(lineage, JSON.stringify(segment.turns.map(entry => entry.turn.id))).map(row => [row.turnId, row] as const));
    const relocate = this.db.prepare('UPDATE turns SET generation = ?, segment = ? WHERE lineage = ? AND turnId = ?');
    const remove = this.db.prepare('DELETE FROM turns WHERE lineage = ? AND turnId = ?');
    const insert = this.db.prepare('INSERT INTO turns VALUES (?, ?, ?, ?, ?)');
    const index = this.db.prepare('INSERT OR IGNORE INTO identities VALUES (?, ?, ?, ?, ?)');
    const outline = this.db.prepare('INSERT INTO outline VALUES (?, ?, ?, ?)');
    const match = this.db.prepare('INSERT INTO native_turn_match VALUES (?, ?, ?, ?, ?)');
    const indexed = this.db.prepare<[number, string], { kind: string; value: string }>(
      'SELECT kind, value FROM identities WHERE lineage = ? AND turnId = ?');
    const unindex = this.db.prepare('DELETE FROM identities WHERE lineage = ? AND kind = ? AND value = ? AND seq = ? AND turnId = ?');
    const rematch = this.db.prepare('UPDATE native_turn_match SET startedAt = ?, referenceId = ? WHERE lineage = ? AND turnId = ?');
    const unoutline = this.db.prepare('DELETE FROM outline WHERE lineage = ? AND turnId = ?');
    for (const entry of segment.turns) {
      const { id, seq } = entry.turn;
      const before = previous.get(id);
      // Moving identical bytes into a new current-segment generation does not change the outline or identities.
      if (before?.sha256 === hashes.get(id)) {
        relocate.run(generation, segment.number, lineage, id);
        continue;
      }
      const keys = new Map<string, [string, string]>();
      const key = (kind: string, value: unknown) => { const json = JSON.stringify(value); keys.set(`${kind}\0${json}`, [kind, json]); };
      for (const one of sameTurnKeys(entry.turn)) key('journal-match', one);
      for (const one of entry.identities ?? []) key(one.kind, one.value);
      if (before?.seq !== seq) {
        remove.run(lineage, id);
        insert.run(lineage, id, seq, segment.number, generation);
        match.run(lineage, id, seq, entry.turn.startedAt ?? null, entry.turn.referenceId ?? null);
        for (const [kind, value] of keys.values()) index.run(lineage, kind, value, seq, id);
        if (entry.outline) outline.run(lineage, seq, id, JSON.stringify(entry.outline));
        continue;
      }
      // The open turn changes at nearly every commit. Deleting it would cascade through every key it holds only to
      // insert them again, so write the difference: the rows end the same as after that delete and insert.
      relocate.run(generation, segment.number, lineage, id);
      rematch.run(entry.turn.startedAt ?? null, entry.turn.referenceId ?? null, lineage, id);
      for (const { kind, value } of indexed.all(lineage, id)) {
        if (!keys.delete(`${kind}\0${value}`)) unindex.run(lineage, kind, value, seq, id);
      }
      for (const [kind, value] of keys.values()) index.run(lineage, kind, value, seq, id);
      unoutline.run(lineage, id);
      if (entry.outline) outline.run(lineage, seq, id, JSON.stringify(entry.outline));
    }
  }

  private segment(lineage: number, number: number): DisplaySegment | null {
    const row = this.db.prepare<[number, number], { json: string }>(`
      SELECT s.json FROM segment_heads h
      JOIN segments s ON (s.generation, s.number) = (h.generation, h.number)
      WHERE h.lineage = ? AND h.number = ?
    `).get(lineage, number);
    return row ? JSON.parse(row.json) as DisplaySegment : null;
  }

  private segmentVersion(generation: number, number: number): DisplaySegment | null {
    const row = this.db.prepare<[number, number], { json: string }>(
      'SELECT json FROM segments WHERE generation = ? AND number = ?',
    ).get(generation, number);
    return row ? JSON.parse(row.json) as DisplaySegment : null;
  }

  async segments(input?: { before?: number; limit?: number }): Promise<readonly DisplaySegment[]> {
    const visible = this.visible();
    if (!visible) return [];
    const limit = pageLimit(input?.limit, DISPLAY_PAGE_TURNS, PAGE_LIMIT);
    return this.db.prepare<[number, number | null, number], { json: string }>(`
      SELECT s.json FROM segment_heads h
      JOIN segments s ON (s.generation, s.number) = (h.generation, h.number)
      WHERE h.lineage = ? AND h.number < COALESCE(?, 9223372036854775807)
      ORDER BY h.number DESC LIMIT ?
    `).all(visible.row.lineage, input?.before ?? null, limit).map(({ json }) => JSON.parse(json) as DisplaySegment);
  }

  async readSegment(number: number): Promise<readonly DisplayTurn[]> {
    return this.withReadLease(async () => {
      const rows = this.db.transaction(() => {
        const visible = this.visible();
        if (!visible) return [];
        return this.db.prepare<[number, number], StoredTurn>(`
          SELECT v.*, s.file FROM segment_heads h
          JOIN segments s ON (s.generation, s.number) = (h.generation, h.number)
          JOIN turn_versions v ON (v.generation, v.segment) = (h.generation, h.number)
          WHERE h.lineage = ? AND h.number = ? ORDER BY v.seq
        `).all(visible.row.lineage, number);
      })();
      return this.readStoredTurns(rows);
    });
  }

  private positions(query: PositionQuery, order: PositionOrder, db = this.db): StoredTurn[] {
    return db.prepare<PositionQuery, StoredTurn>(`
      ${TURN_POSITIONS}
      WHERE t.lineage = @lineage AND t.seq < COALESCE(@before, 9223372036854775807)
        AND t.seq > COALESCE(@after, -9223372036854775808)
      ORDER BY t.seq ${order} LIMIT @limit
    `).all(query);
  }

  async readPage(input?: { beforeTurnId?: string; beforeSeq?: number; limit?: number }): Promise<DisplayPage> {
    return this.withReadLease(async () => {
      const { generation, rows, limit } = this.db.transaction(() => this.pagePositions(input))();
      return { generation, hasOlder: rows.length > limit, turns: await this.readStoredTurns(rows.slice(0, limit).reverse()) };
    });
  }

  private pagePositions(input?: { beforeTurnId?: string; beforeSeq?: number; limit?: number }) {
    const limit = pageLimit(input?.limit, DISPLAY_PAGE_TURNS, PAGE_LIMIT);
    const visible = this.visible();
    if (!visible) return { generation: 0, rows: [], limit };
    const { generation, lineage } = visible.row;
    const beforeId = input?.beforeTurnId;
    const seq = beforeId === undefined ? undefined : this.locateStored(lineage, { kind: 'turn', value: beforeId })?.seq;
    if (beforeId !== undefined && seq === undefined && input?.beforeSeq === undefined) {
      return { generation, rows: [], limit };
    }
    const before = seq === undefined ? input?.beforeSeq : Math.min(seq, input?.beforeSeq ?? seq);
    const rows = this.positions({ lineage, before: before ?? null, after: null, limit: limit + 1 }, 'DESC');
    return { generation, rows, limit };
  }

  private locateStored(lineage: number, identity: DisplayIdentity): StoredTurn | undefined {
    switch (identity.kind) {
      case 'turn':
        return this.db.prepare<[number, string | number], StoredTurn>(`${TURN_POSITIONS} WHERE t.lineage = ? AND t.turnId = ?`)
          .get(lineage, identity.value);
      case 'seq':
        return this.db.prepare<[number, string | number], StoredTurn>(`${TURN_POSITIONS} WHERE t.lineage = ? AND t.seq = ?`)
          .get(lineage, identity.value);
      default:
        return this.db.prepare<[number, string, string], StoredTurn>(`
          ${TURN_POSITIONS}
          WHERE (t.lineage, t.turnId) = (
            SELECT lineage, turnId FROM identities WHERE lineage = ? AND kind = ? AND value = ? ORDER BY seq LIMIT 1
          )
        `).get(lineage, identity.kind, JSON.stringify(identity.value));
    }
  }

  async locate(identity: DisplayIdentity): Promise<DisplayLocation | null> {
    const row = this.db.transaction(() => {
      const visible = this.visible();
      return visible && this.locateStored(visible.row.lineage, identity);
    })();
    if (!row) return null;
    const { generation, segment, turnId, seq, offset, bytes } = row;
    return { generation, segment, turnId, seq, offset, bytes };
  }

  async readTurn(location: DisplayLocation): Promise<DisplayTurn | null> {
    return this.withReadLease(async () => {
      const row = this.db.prepare<DisplayLocation, StoredTurn>(`
        SELECT v.*, s.file FROM turn_versions v
        JOIN segments s ON (s.generation, s.number) = (v.generation, v.segment)
        WHERE v.generation = @generation AND v.segment = @segment AND v.turnId = @turnId
          AND v.seq = @seq AND v.offset = @offset AND v.bytes = @bytes
      `).get(location);
      return row ? (await this.readStoredTurns([row]))[0] : null;
    });
  }

  async *scan(input?: Parameters<DisplayStore['scan']>[0]): AsyncIterable<readonly DisplayTurn[]> {
    if (this.resetFrom !== undefined) return;
    const limit = pageLimit(input?.batchSize, DISPLAY_PAGE_TURNS, PAGE_LIMIT);
    // A separate read transaction pins the index view without blocking this store's own commits.
    const release = await this.acquireReadLease();
    try {
      const snapshot = new Database(this.db.name, { readonly: true, fileMustExist: true });
      try {
        snapshot.exec('BEGIN');
        const row = snapshot.prepare<[], StoredHead>(READ_HEAD).get();
        if (!row || !decodeHead(row)) return;
        const { lineage } = row;
        const before = input?.beforeSeq ?? null;
        let after: number | null = null;
        for (;;) {
          const rows: StoredTurn[] = input?.itemIdentity === undefined
            ? this.positions({ lineage, before, after, limit }, 'ASC', snapshot)
            : this.positionsForItem(snapshot, { lineage, before, after, limit, item: JSON.stringify(input.itemIdentity) });
          if (!rows.length) return;
          yield await this.readStoredTurns(rows);
          after = rows[rows.length - 1].seq;
        }
      } finally { snapshot.close(); }
    } finally { release(); }
  }

  private positionsForItem(db: Database.Database, query: PositionQuery & { item: string }): StoredTurn[] {
    return db.prepare<typeof query, StoredTurn>(`
      ${TURN_POSITIONS}
      JOIN identities i ON i.lineage = t.lineage AND i.turnId = t.turnId
      WHERE i.lineage = @lineage AND i.kind = 'item' AND i.value = @item
        AND i.seq < coalesce(@before, 9223372036854775807) AND i.seq > coalesce(@after, -9223372036854775808)
      ORDER BY i.seq LIMIT @limit
    `).all(query);
  }

  async outline(input: Parameters<DisplayStore['outline']>[0]): Promise<DisplayOutlinePage> {
    return this.db.transaction(() => this.outlinePage(input))();
  }

  private outlinePage(input: Parameters<DisplayStore['outline']>[0]): DisplayOutlinePage {
    const visible = this.visible();
    if (!visible) return { generation: 0, entries: [], hasOlder: false };
    const { lineage, generation } = visible.row;
    const limit = pageLimit(input.limit, DISPLAY_PAGE_TURNS, PAGE_LIMIT);
    const newer = input.direction === 'newer';
    const rows = this.db.prepare<PositionQuery, { json: string }>(`
      SELECT json FROM outline WHERE lineage = @lineage AND seq < COALESCE(@before, 9223372036854775807)
        AND seq > COALESCE(@after, -9223372036854775808)
      ORDER BY seq ${newer ? 'ASC' : 'DESC'} LIMIT @limit
    `).all({ lineage, before: input.beforeSeq ?? null, after: input.afterSeq ?? null, limit: limit + 1 });
    const entries = rows.slice(0, limit).map(row => JSON.parse(row.json) as DisplayOutlineEntry);
    return newer ? { generation, entries, hasOlder: false, hasNewer: rows.length > limit }
      : { generation, entries: entries.reverse(), hasOlder: rows.length > limit };
  }
}

function boundedJson(value: unknown): string {
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > DISPLAY_HEAD_MAX_BYTES) throw new Error('Display decoder state exceeds its persisted limit');
  return json;
}

function decodeHead(row: StoredHead): DisplayHead | null {
  if (row.json === null) return null;
  try {
    const head = JSON.parse(row.json) as DisplayHead | null;
    if (!head) return null;
    if (head.format !== DISPLAY_DIRECTORY_FORMAT) throw new Error(`Unsupported display directory format ${head.format}`);
    return head.generation === row.generation ? head : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}
