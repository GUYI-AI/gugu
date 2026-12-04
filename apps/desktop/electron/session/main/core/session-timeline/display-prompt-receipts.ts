import Database from 'better-sqlite3';
import type { PromptTurn } from '@gugu/session-core/acp/native-prompt';
import { decodeNativePromptReceipt, nativePromptKey, nativePromptTurnKey, promptTurnKey } from '../sessions/native-prompt-receipt-keys';

export function openDisplayPromptReceipts(database: string, sessionId: string) {
  const connection = new Database(database, { readonly: true, fileMustExist: true });
  try {
    const query = readDisplayReceiptKey(connection);
    return {
      hostPrompts: displayPromptLookup(connection, sessionId),
      promptTurns: {
        byReceipt: (digest: string) => {
          const row = query(promptTurnKey(sessionId, digest));
          return row ? JSON.parse(row.value) as PromptTurn[] : [];
        },
        byNativeId: (id: string) => {
          const row = query(nativePromptTurnKey(sessionId, id));
          return row && JSON.parse(row.value) as PromptTurn;
        },
      },
      close: () => connection.close(),
    };
  } catch (error) {
    connection.close();
    throw error;
  }
}

export function displayPromptLookup(connection: Database.Database, sessionId: string) {
  const query = readDisplayReceiptKey(connection);
  return (digest: string) => {
    const row = query(nativePromptKey(sessionId, digest));
    return row && decodeNativePromptReceipt(row.value);
  };
}

function readDisplayReceiptKey(connection: Database.Database) {
  const query = connection.prepare<[string], { value: string }>('SELECT value FROM kv WHERE key = ?');
  return (key: string) => query.get(key);
}
