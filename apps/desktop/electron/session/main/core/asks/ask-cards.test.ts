import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

let root: string;
const home = process.env.GUGU_HOME;
const destination = { chatId: 'room', messageId: 'message', ownerUserId: 'owner' };
const asked = { sessionId: 'session-1', projectId: 'project-1', itemId: 'request-1' };
const question = { question: 'Which?', multiSelect: false, options: [{ optionId: 'a', name: 'a' }] };

async function load() {
  vi.resetModules();
  return import('./ask-cards');
}
/** A store whose poster commits every card it is asked to post. */
async function posted() {
  const cards = await load();
  const post = vi.fn(async (_ask: unknown, remember: (card: typeof destination) => boolean) => { remember(destination); });
  cards.setAskCardPoster(post);
  return { ...cards, post };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gugu-ask-cards-'));
  process.env.GUGU_HOME = root;
});
afterEach(() => {
  if (home === undefined) delete process.env.GUGU_HOME;
  else process.env.GUGU_HOME = home;
  rmSync(root, { recursive: true, force: true });
});

describe('ask cards', () => {
  it('posts one card however often the Ask is reported, and records the noted decision when it ends', async () => {
    const cards = await posted();
    cards.askStarted(asked);
    cards.askStarted(asked);
    await flush();
    cards.askStarted(asked);
    await flush();
    expect(cards.post).toHaveBeenCalledTimes(1);
    cards.noteAskDecision('session-1', 'request-1', cards.optionOutcome([{ optionId: 'yes', name: 'Always allow `rm`', kind: 'allow_always' }], 'yes'));
    cards.askEnded('session-1', 'request-1');
    expect(cards.allAskCards()).toMatchObject([{ ...destination, result: { state: 'answered', answers: [{ selected: ['allowed'] }] } }]);
  });

  it('takes a decision back when it could not be delivered', async () => {
    const cards = await posted();
    cards.askStarted(asked);
    await flush();
    cards.noteAskDecision('session-1', 'request-1', { state: 'rejected' });
    cards.noteAskDecision('session-1', 'request-1', undefined);
    cards.askEnded('session-1', 'request-1');
    expect(cards.allAskCards()[0]!.result).toEqual({ state: 'withdrawn' });
  });

  it('publishes answers only for a question whose words are on the card; the first end wins', async () => {
    const cards = await posted();
    const answered = { state: 'answered' as const, answers: [{ selected: ['a'], other: 'secret' }] };
    cards.askStarted({ ...asked, questions: [question] });
    cards.askStarted({ ...asked, itemId: 'request-2', questions: [question], sourceLink: 'gugu-chat://room/source' });
    await flush();
    for (const itemId of ['request-1', 'request-2']) {
      cards.askEnded('session-1', itemId, answered);
      cards.askEnded('session-1', itemId);
    }
    expect(cards.allAskCards().map((card) => card.result)).toEqual([
      { state: 'answered', answers: [{ selected: ['answered'] }] },
      answered,
    ]);
  });

  it('posts nothing for an Ask that ended before the host could post', async () => {
    const cards = await load();
    cards.askStarted(asked);
    cards.askEnded('session-1', 'request-1', { state: 'allowed' });
    let committed: boolean | undefined;
    cards.setAskCardPoster(async (_ask, remember) => { committed = remember(destination); });
    await flush();
    expect(committed).toBe(false);
    expect(cards.allAskCards()).toEqual([]);
  });

  it('after a restart ends the cards of Asks that died with the process, not those that outlive it', async () => {
    const earlier = await posted();
    earlier.askStarted(asked);
    earlier.askStarted({ ...asked, itemId: 'request-2', outlivesProcess: true });
    await flush();
    const later = await load();
    later.endProcessBoundAskCards();
    expect(later.allAskCards().map((card) => card.result)).toEqual([{ state: 'withdrawn' }, undefined]);
  });
});
