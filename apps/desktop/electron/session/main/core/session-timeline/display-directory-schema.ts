import { DISPLAY_JOURNAL_SCHEMA } from './display-journal-schema';
import { DISPLAY_REPAIR_ROWS_SCHEMA, DISPLAY_REPAIR_SETTLEMENTS_SCHEMA } from './display-repair-schema';

/** The head is a bounded cursor. Historical rows and physical positions have independent indexes. */
export const DISPLAY_DIRECTORY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS head (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    lineage INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS segments (
    generation INTEGER NOT NULL,
    number INTEGER NOT NULL,
    file TEXT NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (generation, number)
  ) WITHOUT ROWID;

  CREATE TABLE IF NOT EXISTS segment_heads (
    lineage INTEGER NOT NULL,
    number INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    PRIMARY KEY (lineage, number),
    FOREIGN KEY (generation, number) REFERENCES segments (generation, number)
  ) WITHOUT ROWID;

  CREATE TABLE IF NOT EXISTS turn_versions (
    generation INTEGER NOT NULL,
    segment INTEGER NOT NULL,
    turnId TEXT NOT NULL,
    seq INTEGER NOT NULL,
    offset INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    PRIMARY KEY (generation, segment, turnId),
    FOREIGN KEY (generation, segment) REFERENCES segments (generation, number)
  ) WITHOUT ROWID;

  ${DISPLAY_REPAIR_ROWS_SCHEMA}
  ${DISPLAY_REPAIR_SETTLEMENTS_SCHEMA}

  CREATE TABLE IF NOT EXISTS display_repairs (
    generation INTEGER NOT NULL,
    segment INTEGER NOT NULL,
    replacement INTEGER NOT NULL,
    PRIMARY KEY (generation, segment),
    FOREIGN KEY (replacement, segment) REFERENCES segments (generation, number)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS display_repair_replacements ON display_repairs (replacement, segment);

  CREATE TABLE IF NOT EXISTS turns (
    lineage INTEGER NOT NULL,
    turnId TEXT NOT NULL,
    seq INTEGER NOT NULL,
    segment INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    PRIMARY KEY (lineage, turnId),
    UNIQUE (lineage, seq),
    FOREIGN KEY (generation, segment, turnId) REFERENCES turn_versions (generation, segment, turnId)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS turns_by_segment ON turns (lineage, segment);

  CREATE TABLE IF NOT EXISTS identities (
    lineage INTEGER NOT NULL,
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    seq INTEGER NOT NULL,
    turnId TEXT NOT NULL,
    PRIMARY KEY (lineage, kind, value, seq, turnId),
    FOREIGN KEY (lineage, turnId) REFERENCES turns (lineage, turnId) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS identities_by_turn ON identities (lineage, turnId);

  CREATE TABLE IF NOT EXISTS outline (
    lineage INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    turnId TEXT NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (lineage, seq),
    FOREIGN KEY (lineage, turnId) REFERENCES turns (lineage, turnId) ON DELETE CASCADE
  ) WITHOUT ROWID;
  DROP INDEX IF EXISTS outline_by_turn;
  CREATE UNIQUE INDEX IF NOT EXISTS outline_by_turn_id ON outline (lineage, turnId);

  CREATE TABLE IF NOT EXISTS native_turn_match (
    lineage INTEGER NOT NULL,
    turnId TEXT NOT NULL,
    seq INTEGER NOT NULL,
    startedAt REAL,
    referenceId TEXT,
    PRIMARY KEY (lineage, turnId),
    FOREIGN KEY (lineage, turnId) REFERENCES turns (lineage, turnId) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS native_turn_by_reference ON native_turn_match (lineage, referenceId, seq DESC);
  ${DISPLAY_JOURNAL_SCHEMA}
  CREATE TABLE IF NOT EXISTS display_decoder_owners (owner TEXT PRIMARY KEY) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS display_decoder_active (
    owner TEXT NOT NULL REFERENCES display_decoder_owners (owner) ON DELETE CASCADE,
    stem TEXT NOT NULL,
    file TEXT NOT NULL,
    PRIMARY KEY (owner, stem)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS display_decoder_child_cursor (
    owner TEXT NOT NULL REFERENCES display_decoder_owners (owner) ON DELETE CASCADE,
    stem TEXT NOT NULL,
    child TEXT NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (owner, stem, child)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS display_pending_unlink (
    file TEXT PRIMARY KEY,
    retryAt INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'segment' CHECK (kind IN ('segment', 'decoder'))
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS display_unlink_by_retry ON display_pending_unlink (kind, retryAt, file);
  CREATE INDEX IF NOT EXISTS display_segments_by_file ON segments (file);
  CREATE INDEX IF NOT EXISTS display_heads_by_version ON segment_heads (generation, number);
  CREATE INDEX IF NOT EXISTS display_turns_by_version ON turns (generation, segment, turnId);
  CREATE INDEX IF NOT EXISTS display_journal_by_version ON journal_display (nativeGeneration, nativeSegment, turnId)
    WHERE nativeGeneration IS NOT NULL;
`;
