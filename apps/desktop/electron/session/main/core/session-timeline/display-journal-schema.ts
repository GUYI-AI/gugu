/** The native segment directory owns original bodies. These indexes own only journal input and the mixed order. */
export const DISPLAY_JOURNAL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS journal_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL,
    resume TEXT
  );
  INSERT OR IGNORE INTO journal_state VALUES (1, 0, NULL);
  CREATE TABLE IF NOT EXISTS journal_body (
    digest TEXT PRIMARY KEY, body TEXT NOT NULL, outline TEXT, identities TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS journal_input (
    position INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    turnId TEXT NOT NULL,
    startedAt REAL,
    referenceId TEXT,
    recorded INTEGER NOT NULL,
    keys TEXT NOT NULL,
    digest TEXT NOT NULL REFERENCES journal_body (digest)
  );
  CREATE INDEX IF NOT EXISTS journal_input_body ON journal_input (digest);
  CREATE TABLE IF NOT EXISTS journal_head (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    nativeGeneration INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS journal_applied_outcome (
    position INTEGER PRIMARY KEY, turnId TEXT NOT NULL, journalDigest TEXT NOT NULL, nativeDigest TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS journal_applied_outcome_turn ON journal_applied_outcome (turnId, position);
  CREATE TABLE IF NOT EXISTS journal_display (
    seq INTEGER PRIMARY KEY,
    turnId TEXT NOT NULL,
    nativeGeneration INTEGER,
    nativeSegment INTEGER,
    nativeSeq INTEGER,
    journalDigest TEXT REFERENCES journal_body (digest),
    body TEXT,
    outline TEXT,
    digest TEXT,
    FOREIGN KEY (nativeGeneration, nativeSegment, turnId) REFERENCES turn_versions (generation, segment, turnId)
  );
  CREATE INDEX IF NOT EXISTS journal_display_turn ON journal_display (turnId, seq);
  CREATE INDEX IF NOT EXISTS journal_display_body ON journal_display (journalDigest);
  CREATE TABLE IF NOT EXISTS journal_display_identity (
    kind TEXT NOT NULL, value TEXT NOT NULL, seq INTEGER NOT NULL,
    PRIMARY KEY (kind, value, seq),
    FOREIGN KEY (seq) REFERENCES journal_display (seq) ON DELETE CASCADE
  ) WITHOUT ROWID;
`;

export const DISPLAY_JOURNAL_STAGING = `
  CREATE TEMP TABLE journal_target (position INTEGER PRIMARY KEY, turnId TEXT);
  CREATE INDEX temp.journal_target_turn ON journal_target (turnId, position);
  CREATE TEMP TABLE journal_effect (
    position INTEGER PRIMARY KEY, turnId TEXT NOT NULL, journalDigest TEXT NOT NULL, nativeDigest TEXT NOT NULL
  );
  CREATE INDEX temp.journal_effect_turn ON journal_effect (turnId, position);
  CREATE TEMP TABLE journal_changed_turn (turnId TEXT PRIMARY KEY) WITHOUT ROWID;
  CREATE TEMP TABLE journal_patch (turnId TEXT PRIMARY KEY, body TEXT NOT NULL, outline TEXT, digest TEXT NOT NULL);
  CREATE TEMP TABLE journal_frontier (startedAt REAL PRIMARY KEY, seq INTEGER NOT NULL);
`;

/** Reuse an outcome body only when its original row and every matched journal input are identical. */
export const PREPARE_JOURNAL_EFFECTS = `
  INSERT INTO journal_effect
  SELECT r.position, r.turnId, j.digest, v.sha256
  FROM journal_target r JOIN journal_input j USING(position)
  JOIN turns n ON n.lineage = (SELECT lineage FROM head) AND n.turnId = r.turnId
  JOIN turn_versions v ON (v.generation, v.segment, v.turnId) = (n.generation, n.segment, n.turnId);

  INSERT OR IGNORE INTO journal_changed_turn
  SELECT e.turnId FROM journal_effect e LEFT JOIN journal_applied_outcome p USING (position)
  WHERE e.turnId IS NOT p.turnId OR e.journalDigest IS NOT p.journalDigest OR e.nativeDigest IS NOT p.nativeDigest;

  INSERT OR IGNORE INTO journal_changed_turn
  SELECT p.turnId FROM journal_applied_outcome p LEFT JOIN journal_effect e USING (position)
  WHERE p.turnId IS NOT e.turnId;

  INSERT INTO journal_patch
  SELECT d.turnId, d.body, d.outline, d.digest FROM journal_display d
  WHERE d.nativeGeneration IS NOT NULL AND d.body IS NOT NULL
    AND EXISTS (SELECT 1 FROM journal_effect e WHERE e.turnId = d.turnId)
    AND NOT EXISTS (SELECT 1 FROM journal_changed_turn c WHERE c.turnId = d.turnId);
`;

/** Match a recorded outcome by the last native reference, then nearest unnamed key (last if equally near). */
export const MATCH_JOURNAL = `
  INSERT INTO journal_target
  SELECT j.position, coalesce((
    SELECT n.turnId FROM native_turn_match n
    WHERE n.lineage = @lineage AND n.referenceId = j.referenceId ORDER BY n.seq DESC LIMIT 1
  ), (
    SELECT n.turnId FROM json_each(j.keys) k
    JOIN identities i ON i.lineage = @lineage AND i.kind = 'journal-match' AND i.value = json_quote(k.value)
    JOIN native_turn_match n ON n.lineage = i.lineage AND n.turnId = i.turnId
    WHERE n.referenceId IS NULL
    ORDER BY (n.startedAt IS NULL OR j.startedAt IS NULL), abs(n.startedAt - j.startedAt), n.seq DESC LIMIT 1
  )) FROM journal_input j WHERE j.recorded = 1
`;

/** Only a new high timestamp can be the first native turn strictly after a journal turn. */
export const JOURNAL_FRONTIER = `
  INSERT INTO journal_frontier
  SELECT startedAt, seq FROM (
    SELECT startedAt, seq, max(startedAt) OVER (ORDER BY seq ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prior
    FROM native_turn_match WHERE lineage = @lineage AND startedAt IS NOT NULL
  ) WHERE prior IS NULL OR startedAt > prior
`;

/**
 * Each journal row goes before the first strictly newer native row available where the previous journal row landed.
 * The running max keeps original journal order even when timestamps run backwards. An unmatched recorded outcome
 * is the sole trigger for the legacy stable sort; ties put ordinary notifications before recorded outcomes.
 */
export const MERGE_JOURNAL = `
  INSERT INTO journal_display (seq, turnId, nativeGeneration, nativeSegment, nativeSeq, journalDigest, body, outline, digest)
  WITH pending AS (
    SELECT j.position, j.turnId, j.startedAt, row_number() OVER (ORDER BY
      CASE WHEN @sort = 1 THEN coalesce(j.startedAt, 0) END, j.recorded, j.position
    ) AS journalOrder
    FROM journal_input j LEFT JOIN journal_target r ON r.position = j.position
    WHERE r.turnId IS NULL
  ), placed AS (
    SELECT p.*, max(coalesce((
      SELECT f.seq FROM journal_frontier f
      WHERE p.startedAt IS NULL OR f.startedAt > p.startedAt ORDER BY f.startedAt LIMIT 1
    ), @afterLast)) OVER (ORDER BY p.journalOrder) AS slot
    FROM pending p
  ), combined AS (
    SELECT n.seq AS slot, 1 AS native, 0 AS journalOrder, n.turnId, n.generation, n.segment, n.seq, NULL AS journalPosition
    FROM turns n WHERE n.lineage = @lineage
    UNION ALL
    SELECT p.slot, 0, p.journalOrder, p.turnId, NULL, NULL, NULL, p.position
    FROM placed p
  ), numbered AS (
    SELECT row_number() OVER (ORDER BY slot, native, journalOrder) - 1 AS position, *
    FROM combined
  )
  SELECT n.position, n.turnId, n.generation, n.segment, n.seq, j.digest, p.body,
    coalesce(b.outline, p.outline, o.json), coalesce(j.digest, p.digest, v.sha256)
  FROM numbered n
  LEFT JOIN journal_input j ON j.position = n.journalPosition
  LEFT JOIN journal_body b ON b.digest = j.digest
  LEFT JOIN journal_patch p ON n.native = 1 AND p.turnId = n.turnId
  LEFT JOIN outline o ON n.native = 1 AND o.lineage = @lineage AND o.seq = n.seq
  LEFT JOIN turn_versions v ON (v.generation, v.segment, v.turnId) = (n.generation, n.segment, n.turnId)
`;
