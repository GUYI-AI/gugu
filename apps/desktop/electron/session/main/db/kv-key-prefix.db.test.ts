import { openFixture, type FixtureDb } from '@tooling/utils/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kvKeyPrefix } from './kv-key-prefix';
import { kv } from './schema';

let fixture: FixtureDb;
beforeAll(async () => {
  fixture = await openFixture('empty');
  fixture.db.insert(kv).values(['a:1', 'a:2', 'a;x', 'A:3', 'a_1', 'ab:1', 'a:', 'b:1'].map((key) => ({ key, value: '1' }))).run();
});
afterAll(() => fixture.close());

describe('kvKeyPrefix', () => {
  it('matches exactly the keys that start with the prefix: case-sensitive, no wildcards', () => {
    const keys = fixture.db.select({ key: kv.key }).from(kv).where(kvKeyPrefix('a:')).all().map((row) => row.key).sort();
    expect(keys).toEqual(['a:', 'a:1', 'a:2']);
  });

  it('reads a range of the key index, not the whole table (LIKE and substr() scan every row)', () => {
    const { sql, params } = fixture.db.select({ key: kv.key }).from(kv).where(kvKeyPrefix('a:')).toSQL();
    const plan = fixture.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>;
    expect(plan.map((row) => row.detail).join('\n')).toMatch(/SEARCH kv USING (COVERING )?INDEX \S+ \(key>\? AND key<\?\)/);
  });

  it('refuses an empty prefix rather than reading every row', () => {
    expect(() => kvKeyPrefix('')).toThrow();
  });
});
