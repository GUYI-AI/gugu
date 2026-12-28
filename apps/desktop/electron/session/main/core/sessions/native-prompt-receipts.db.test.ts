import type { TranscriptTurn } from '@gugu/session-core/acp';
import { HOST_PROMPT_HASH } from '@gugu/session-core/acp/native-prompt';
import type { AppDb } from '@main/db/client';
import { openFixture } from '@tooling/utils/db';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepNativePromptReceipts, nativePromptReceipt, promptTurnByNativeId, promptTurnsByReceipt } from './native-prompt-receipts';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));

const digest = 'a'.repeat(64);
const turn = (id: string, text: string, replies: string[]): TranscriptTurn => ({
  id, referenceId: `ref-${id}`, seq: 1, initiator: 'user',
  items: [
    { kind: 'message', id: `${id}:ask`, seq: 1, role: 'user', text, _meta: { [HOST_PROMPT_HASH]: digest } },
    ...replies.map((native, index) => ({ kind: 'message' as const, id: `s:message:${native}`, seq: index + 2, role: 'assistant' as const, text: native })),
  ],
});

describe('keepNativePromptReceipts', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  /** Rows written over the life of the connection: an upsert of the same value counts too. */
  const written = () => fixture.db.get<{ n: number }>(sql`select total_changes() as n`)!.n;

  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES('p','Fixture','/fixture'); INSERT INTO sessions(id,project_id) VALUES('s','p')");
  });
  afterEach(() => {
    mocks.db = undefined;
    fixture.sqlite.close();
  });

  it('writes a running turn only where it says something new', () => {
    keepNativePromptReceipts('s', turn('one', 'Go', ['m1']));
    const first = written();
    keepNativePromptReceipts('s', turn('one', 'Go', ['m1']));
    expect(written()).toBe(first);
    keepNativePromptReceipts('s', turn('one', 'Go', ['m1', 'm2']));
    expect(written()).toBe(first + 1);
    expect(promptTurnByNativeId('s', 'm2')).toMatchObject({ turn: 'one' });
  });

  it('keeps every turn the same words opened, and two originals of one receipt as unknown', () => {
    keepNativePromptReceipts('s', turn('one', 'Go', []));
    keepNativePromptReceipts('s', turn('two', 'Go', []));
    expect(promptTurnsByReceipt('s', digest).map(link => link.turn)).toEqual(['one', 'two']);
    expect(nativePromptReceipt('s', digest)).toMatchObject({ text: 'Go' });
    keepNativePromptReceipts('s', turn('three', 'Stop', []));
    expect(nativePromptReceipt('s', digest)).toBeNull();
    const settled = written();
    keepNativePromptReceipts('s', turn('three', 'Stop', []));
    expect(written()).toBe(settled);
  });
});
