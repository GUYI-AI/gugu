import type { TranscriptTurn } from '../acp/models/turns/turn';
import type { RecordCursor, RecordImageRef, SessionRecordHarness, SessionRecordResume, Settlement, TurnStart } from './contract';
import type { DeliveryReadFacts } from '../../../core/src/local/agent/deliveryEnvelope';

export const DISPLAY_DIRECTORY_FORMAT = 1;
/** Display files: one complete, versioned turn per JSONL row. */
export const DISPLAY_SEGMENT_FORMAT = 3;
export const DISPLAY_SEGMENT_BYTES = 32_000_000;
export const DISPLAY_HEAD_MAX_BYTES = 65_536;
export const DISPLAY_PAGE_TURNS = 20;
export const DISPLAY_CACHED_SEGMENTS = 3;
export const DISPLAY_INDEX_BATCH_KEYS = 200;

export type DisplaySourceIdentity = {
  harness: SessionRecordHarness;
  providerSessionId: string;
  path: string;
  inode: number;
  bytes: number;
  mtimeMs: number;
};

/** Original published identities, not a new numbering of a paged subset. */
export type TurnPublishState = {
  metaSeq: number;
  orderSeq: number;
  touchedSeq: number;
  items: readonly (readonly [string, number])[];
};
export type DisplayImageLocation = { itemId: string; refs: readonly (RecordImageRef | null)[] };
export type DisplayIdentityKind = 'turn' | 'seq' | 'item' | 'nativeMessage' | 'delivery';
export type DisplayIdentity = { kind: DisplayIdentityKind; value: string | number };
export type DisplayOutlineInput = {
  itemId: string;
  reference: string;
  first: boolean;
  segments: number | null;
  candidates: { text: string; sender: Pick<DeliveryReadFacts, 'route' | 'from' | 'fromId' | 'fromType' | 'chatKind' | 'sourceLink'> | null }[];
  reply: string;
};
export type DisplayOutlineEntry = {
  turnId: string;
  seq: number;
  startedAt?: number;
  /** Existing outline projections, bounded before they enter the directory. */
  inputs: readonly (DisplayOutlineInput & { nativePrompt?: string; hidden?: boolean })[];
};
export type DisplayTurn = {
  turn: TranscriptTurn;
  start: TurnStart | null;
  published: TurnPublishState;
  images: readonly DisplayImageLocation[];
  /** Reducer state tied to this turn, kept out of the bounded directory head. */
  control?: unknown;
  settlements?: readonly import('./contract').Settlement[];
  identities?: readonly DisplayIdentity[];
  outline?: DisplayOutlineEntry;
  /** User items kept in the native form. Host receipts are applied only when projecting them. */
  nativePromptItems?: readonly number[];
  /** Native parts of a published name, used to replay that exact name even after a receipt changes. */
  nativeTurnIds?: readonly string[];
};

/** No completed-turn payloads or historical key collections; active payload lives in the current segment. */
export type DisplayTailState = {
  /** Bounded parser/publication control state; the producer owns its versioned shape. */
  data: unknown;
  turnIndexBase: number;
  seq: number;
  lastAt: number | null;
  lastBoundaryMessageId: string | null;
  /** The host has joined adjacent source turns under one published identity in this history. */
  joinedNativeTurns?: true;
};
export type DisplayHead = {
  format: typeof DISPLAY_DIRECTORY_FORMAT;
  generation: number;
  epoch: string;
  source: DisplaySourceIdentity;
  /** Only bounded decoder state and disk-index references; never historical UUID arrays. */
  resume: SessionRecordResume | null;
  state: DisplayTailState;
  sourceBytes: number;
  turnCount: number;
  currentSegment: number | null;
};

/** A bounded restart recipe for repairing this segment, without rebuilding its valid predecessors. */
export type DisplayRestartPoint = {
  source: DisplaySourceIdentity;
  resume: SessionRecordResume | null;
  state: DisplayTailState;
  sourceBytes: number;
};
export type DisplaySegment = {
  number: number;
  generation: number;
  format: number;
  file: string;
  sealed: boolean;
  bytes: number;
  /** Size in the original expanded row encoding when it differs from bytes. */
  logicalBytes?: number;
  sha256: string;
  firstTurnId: string;
  lastTurnId: string;
  firstSeq: number;
  lastSeq: number;
  firstAt: number | null;
  lastAt: number | null;
  from: DisplayRestartPoint;
  to: DisplayRestartPoint;
};
export type DisplayLocation = {
  generation: number;
  segment: number;
  turnId: string;
  seq: number;
  offset: number;
  bytes: number;
};
export type DisplayPage = {
  generation: number;
  turns: readonly DisplayTurn[];
  hasOlder: boolean;
};
export type DisplayOutlinePage = {
  generation: number;
  entries: readonly DisplayOutlineEntry[];
  hasOlder: boolean;
  hasNewer?: boolean;
};
export type DisplaySegmentWrite = {
  number: number;
  sealed: boolean;
  turns: readonly DisplayTurn[];
  from: DisplayRestartPoint;
  to: DisplayRestartPoint;
};
export type DisplayCommit = {
  expectedGeneration: number | null;
  head: Omit<DisplayHead, 'format' | 'generation'>;
  /** Segments produced by one bounded decoder block, with at most one current segment. A large single turn stands alone. */
  segments: readonly DisplaySegmentWrite[];
  /** Repair one corrupt sealed segment from its original from/to range, without moving the head. */
  repairSegment?: number;
  /** Convert only the referenced segment, preserving its range and source checkpoint. */
  upgradeSegment?: number;
  /** The immutable physical version held by a reader, which may belong to a prior lineage. */
  upgradeGeneration?: number;
};

/** Synchronous disk lookups used inside decoders. Writes share the directory's next commit/rollback boundary. */
export interface DisplayIndex {
  get(namespace: string, key: string): string | undefined;
  /** A batch sees the same staged values and tombstones as point reads. */
  getMany(namespace: string, keys: readonly string[]): ReadonlyMap<string, string>;
  set(namespace: string, key: string, value: string): void;
  delete(namespace: string, key: string): void;
  /** Bounded ordered scan; no API returning all keys. */
  scan(namespace: string, input?: { after?: string; limit?: number }): readonly (readonly [string, string])[];
}

export interface DisplayStore {
  readonly index: DisplayIndex;
  /** Snapshot metadata only: current-history settlements without loading historical turn bodies. */
  readSettlements?(): { lineage: number | null; settlements: readonly Settlement[] };
  /** Pin physical positions for a compound operation such as locate followed by readTurn. */
  withReadLease?<T>(work: () => Promise<T>): Promise<T>;
  head(): Promise<DisplayHead | null>;
  /** New segment files are renamed first; directory/head/index become visible in one CAS transaction. */
  commit(input: DisplayCommit): Promise<DisplayHead>;
  segments(input?: { before?: number; limit?: number }): Promise<readonly DisplaySegment[]>;
  /** Physical rows in this segment's committed generation, including superseded turn versions. */
  readSegment(number: number): Promise<readonly DisplayTurn[]>;
  readPage(input?: { beforeTurnId?: string; beforeSeq?: number; limit?: number }): Promise<DisplayPage>;
  locate(input: DisplayIdentity): Promise<DisplayLocation | null>;
  readTurn(location: DisplayLocation): Promise<DisplayTurn | null>;
  scan(input?: { beforeSeq?: number; batchSize?: number; itemIdentity?: string }): AsyncIterable<readonly DisplayTurn[]>;
  outline(input: { beforeSeq?: number; afterSeq?: number; limit: number; direction?: 'newer' }): Promise<DisplayOutlinePage>;
  /** Reject an incompatible generation; retain valid segments until the replacement commits. */
  reset(): Promise<void>;
  /** Delete the legacy display file only after the first full read and new directory commit succeeded. */
  finishLegacyUpgrade(): Promise<void>;
  close(): Promise<void>;
}

/** Read-side handle; the current timeline keeps only the visible window and live state. */
export type SessionDisplayReading = {
  store: DisplayStore;
  generation: number;
  cursor: RecordCursor;
};
