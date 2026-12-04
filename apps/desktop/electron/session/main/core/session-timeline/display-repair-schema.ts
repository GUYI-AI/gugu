const columns = `
  generation INTEGER NOT NULL,
  segment INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  projection TEXT NOT NULL,
  PRIMARY KEY (generation, segment, seq),
  FOREIGN KEY (generation, segment) REFERENCES segments (generation, number)
`;

// Projections are commonly about 2 KiB. Rowid leaf pages keep those values inline;
// the former WITHOUT ROWID index forced each one into its own overflow page.
export const DISPLAY_REPAIR_ROWS_SCHEMA = `CREATE TABLE IF NOT EXISTS display_repair_rows (${columns});`;
export const DISPLAY_REPAIR_SETTLEMENTS_SCHEMA = `
  CREATE INDEX IF NOT EXISTS display_repair_settlements ON display_repair_rows (generation, segment, seq)
    WHERE json_array_length(projection, '$.settlements') > 0;
`;
