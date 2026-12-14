import { and, gte, lt, type SQL } from 'drizzle-orm';
import { kv } from './schema';

/**
 * @@@kv-prefix - Rows whose key starts with `prefix`, as a range on the key index.
 * ❌ `LIKE 'p%'` / `substr(key, …) = 'p'`: SQLite cannot use the index for either, so every call walks the whole table
 * (150k+ rows on a long-lived host, ~100 ms on the main thread each).
 */
export function kvKeyPrefix(prefix: string): SQL {
  if (!prefix) throw new Error('kvKeyPrefix needs a non-empty prefix');
  const end = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
  return and(gte(kv.key, prefix), lt(kv.key, end))!;
}
