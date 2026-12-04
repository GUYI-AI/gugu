import Database from 'better-sqlite3';
import { join } from 'node:path';
import {
  DISPLAY_PAGE_TURNS, type DisplayHead, type DisplayIdentity, type DisplayLocation, type DisplayOutlineEntry,
  type DisplayOutlinePage, type DisplayPage, type DisplayStore, type DisplayTurn,
} from '@gugu/session-core/session-record/display-contract';
import { pageLimit } from './display-directory-index';
import type { StoredTurn } from './display-segment-disk';
import { openDisplayStore, sessionDisplayDirectory, type DisplayRecovery } from './display-store';

export type JournalHead = { nativeGeneration: number; revision: number; json: string };
export function currentJournalHead(db: Database.Database): JournalHead | undefined {
  return db.prepare<[], JournalHead>('SELECT nativeGeneration, revision, json FROM journal_head').get();
}

type Position = { seq: number; turnId: string };
type JournalRow = Position & { body: string | null; outline: string | null; generation: number | null; segment: number;
  nativeSeq: number; offset: number; bytes: number; sha256: string; file: string };
const ROWS = `
  SELECT j.seq, j.turnId, coalesce(j.body, b.body) AS body, j.outline,
    v.generation, v.segment, v.seq AS nativeSeq, v.offset, v.bytes, v.sha256, s.file
  FROM journal_display j
  LEFT JOIN journal_body b ON b.digest = j.journalDigest
  LEFT JOIN turn_versions v ON (v.generation, v.segment, v.turnId) = (j.nativeGeneration, j.nativeSegment, j.turnId)
  LEFT JOIN segments s ON (s.generation, s.number) = (v.generation, v.segment)
`;

export async function openReadableSessionDisplay(userData: string, sessionId: string, recovery?: DisplayRecovery): Promise<DisplayStore> {
  const native = await openDisplayStore(userData, sessionId, { readonly: true, recovery });
  const directory = sessionDisplayDirectory(userData, sessionId);
  try {
    return new JournalReader(new Database(join(directory, 'directory.sqlite'), { readonly: true }), native).store();
  } catch (error) {
    await native.close();
    throw error;
  }
}

/** Reads positions from a single committed projection. The original provider bodies still live in their segments. */
export class JournalReader {
  constructor(private readonly db: Database.Database, private readonly native: Awaited<ReturnType<typeof openDisplayStore>>) {}

  store(): DisplayStore {
    const read: Pick<DisplayStore, 'head' | 'readPage' | 'scan' | 'locate' | 'readTurn' | 'outline' | 'close'> = {
      head: () => this.head(), readPage: input => this.readPage(input), scan: input => this.scan(input),
      locate: input => this.locate(input), readTurn: input => this.readTurn(input), outline: input => this.outline(input),
      close: async () => { this.db.close(); await this.native.close(); },
    };
    return new Proxy(this.native, {
      get(target, name) {
        if (Object.hasOwn(read, name)) return Reflect.get(read, name);
        const value = Reflect.get(target, name, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  private async head(): Promise<DisplayHead | null> {
    const row = currentJournalHead(this.db);
    return row ? JSON.parse(row.json) as DisplayHead : this.native.head();
  }

  private async readPage(input?: Parameters<DisplayStore['readPage']>[0]): Promise<DisplayPage> {
    return this.native.withReadLease(async () => {
      const page = this.db.transaction(() => {
        const row = currentJournalHead(this.db);
        if (!row) return;
        const { generation } = JSON.parse(row.json) as DisplayHead;
        const limit = pageLimit(input?.limit, DISPLAY_PAGE_TURNS, 256);
        const id = input?.beforeTurnId;
        const beforeId = id === undefined ? undefined : this.position({ kind: 'turn', value: id })?.seq;
        if (id !== undefined && beforeId === undefined && input?.beforeSeq === undefined) return { generation, limit, rows: [] };
        const before = beforeId === undefined ? input?.beforeSeq : Math.min(beforeId, input?.beforeSeq ?? beforeId);
        const rows = this.positions(this.db, before, undefined, limit + 1, 'DESC');
        return { generation, limit, rows };
      })();
      if (!page) return this.native.readPage(input);
      return { generation: page.generation, hasOlder: page.rows.length > page.limit,
        turns: await this.bodies(page.rows.slice(0, page.limit).reverse()) };
    });
  }

  private position(input: DisplayIdentity): Position | undefined {
    if (input.kind === 'turn') return this.db.prepare<[string | number], Position>(
      'SELECT seq, turnId FROM journal_display WHERE turnId = ? ORDER BY seq LIMIT 1',
    ).get(input.value);
    if (input.kind === 'seq') return this.db.prepare<[string | number], Position>(
      'SELECT seq, turnId FROM journal_display WHERE seq = ?',
    ).get(input.value);
    return this.db.prepare<[string, string], Position>(`
      SELECT d.seq, d.turnId FROM journal_display_identity i JOIN journal_display d USING(seq)
      WHERE i.kind = ? AND i.value = ? ORDER BY i.seq LIMIT 1
    `).get(input.kind, JSON.stringify(input.value));
  }

  private async locate(input: DisplayIdentity): Promise<DisplayLocation | null> {
    const found = this.db.transaction(() => {
      const row = currentJournalHead(this.db);
      if (!row) return undefined;
      const position = this.position(input);
      if (!position) return null;
      const { generation } = JSON.parse(row.json) as DisplayHead;
      // A virtual segment still bounds point-read caching to the same number of windows.
      return { ...position, generation, segment: -1 - Math.floor(position.seq / DISPLAY_PAGE_TURNS), offset: position.seq, bytes: 0 };
    })();
    return found === undefined ? this.native.locate(input) : found;
  }

  private async readTurn(location: DisplayLocation): Promise<DisplayTurn | null> {
    if (location.segment >= 0) return this.native.readTurn(location);
    return this.native.withReadLease(async () => {
      const row = this.db.transaction(() => {
        const head = currentJournalHead(this.db);
        if (!head || (JSON.parse(head.json) as DisplayHead).generation !== location.generation) return;
        return this.db.prepare<[number, string], JournalRow>(`${ROWS} WHERE j.seq = ? AND j.turnId = ?`).get(location.seq, location.turnId);
      })();
      return row ? (await this.bodies([row]))[0] : null;
    });
  }

  private positions(db: Database.Database, before: number | undefined, after: number | undefined, limit: number, order: 'ASC' | 'DESC') {
    return db.prepare<[number, number, number], JournalRow>(`
      ${ROWS} WHERE j.seq < ? AND j.seq > ? ORDER BY j.seq ${order} LIMIT ?
    `).all(before ?? Number.MAX_SAFE_INTEGER, after ?? -1, limit);
  }

  private async *scan(input?: Parameters<DisplayStore['scan']>[0]): AsyncIterable<readonly DisplayTurn[]> {
    const release = await this.native.acquireReadLease();
    try {
      const snapshot = new Database(this.db.name, { readonly: true });
      try {
        snapshot.exec('BEGIN');
        if (!currentJournalHead(snapshot)) { yield* this.native.scan(input); return; }
        const limit = pageLimit(input?.batchSize, DISPLAY_PAGE_TURNS, 256);
        let after: number | undefined;
        for (;;) {
          const rows = input?.itemIdentity === undefined
            ? this.positions(snapshot, input?.beforeSeq, after, limit, 'ASC')
            : this.positionsForItem(snapshot, input.itemIdentity, input.beforeSeq, after, limit);
          if (rows.length === 0) return;
          yield await this.bodies(rows);
          after = rows.at(-1)!.seq;
        }
      } finally { snapshot.close(); }
    } finally { release(); }
  }

  private positionsForItem(db: Database.Database, item: string, before: number | undefined, after: number | undefined, limit: number) {
    return db.prepare<[string, number, number, number], JournalRow>(`
      ${ROWS} JOIN journal_display_identity i ON i.seq = j.seq
      WHERE i.kind = 'item' AND i.value = ? AND i.seq < ? AND i.seq > ? ORDER BY i.seq LIMIT ?
    `).all(JSON.stringify(item), before ?? Number.MAX_SAFE_INTEGER, after ?? -1, limit);
  }

  private async outline(input: Parameters<DisplayStore['outline']>[0]): Promise<DisplayOutlinePage> {
    const result = this.db.transaction(() => {
      const row = currentJournalHead(this.db);
      if (!row) return;
      const { generation } = JSON.parse(row.json) as DisplayHead;
      const limit = pageLimit(input.limit, DISPLAY_PAGE_TURNS, 256);
      const newer = input.direction === 'newer';
      const rows = this.db.prepare<[number, number, number], { seq: number; outline: string }>(`
        SELECT seq, outline FROM journal_display WHERE outline IS NOT NULL AND seq < ? AND seq > ?
        ORDER BY seq ${newer ? 'ASC' : 'DESC'} LIMIT ?
      `).all(input.beforeSeq ?? Number.MAX_SAFE_INTEGER, input.afterSeq ?? -1, limit + 1);
      const entries = rows.slice(0, limit).map(({ seq, outline }) => ({ ...JSON.parse(outline) as DisplayOutlineEntry, seq }));
      return newer ? { generation, entries, hasOlder: false, hasNewer: rows.length > limit }
        : { generation, entries: entries.reverse(), hasOlder: rows.length > limit };
    })();
    return result ?? this.native.outline(input);
  }

  private async bodies(rows: readonly JournalRow[]): Promise<DisplayTurn[]> {
    const native: StoredTurn[] = rows.flatMap(row => row.body === null && row.generation !== null ? [{
      generation: row.generation, segment: row.segment, turnId: row.turnId, seq: row.nativeSeq,
      offset: row.offset, bytes: row.bytes, sha256: row.sha256, file: row.file,
    }] : []);
    const loaded = await this.native.readStoredTurns(native);
    let index = 0;
    return rows.map(row => {
      const entry = row.body === null ? loaded[index++]! : JSON.parse(row.body) as DisplayTurn;
      const seq = row.seq;
      return { ...entry, turn: { ...entry.turn, seq }, ...(entry.outline ? { outline: { ...entry.outline, seq } } : {}) };
    });
  }
}
