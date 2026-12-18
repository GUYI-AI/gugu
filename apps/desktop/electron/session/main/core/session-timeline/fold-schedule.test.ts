import { describe, expect, it } from 'vitest';
import { startable, type FoldJob, type FoldLane } from './fold-schedule';

type Width = Record<FoldLane, number>;
const ONE: Width = { open: 1, index: 1 };

type Job = FoldJob & { id: number };
const job = (id: number, session: string, lane: FoldLane): Job => ({ id, session, lane });

/** A run of random asks and finishes, folds started as `startable` says; returns the first rule broken, if any. */
function simulate(seed: number, width: Width) {
  let state = seed;
  const random = (n: number) => { state = (state * 1103515245 + 12345) % 2 ** 31; return state % n; };
  const queued: Job[] = [];
  const running: Job[] = [];
  const asked: Job[] = [];
  const started: Job[] = [];
  let next = 0;
  for (let step = 0; step < 300; step += 1) {
    if (random(2) || running.length === 0) {
      const ask = job(next++, `s${random(4)}`, random(2) ? 'open' : 'index');
      queued.push(ask);
      asked.push(ask);
    } else {
      running.splice(random(running.length), 1);
    }
    for (const start of startable(queued, running, width)) {
      queued.splice(queued.indexOf(start), 1);
      running.push(start);
      started.push(start);
    }
    // At most a lane's width of folds in it, and never two of one session.
    for (const lane of ['open', 'index'] as const) {
      if (running.filter((j) => j.lane === lane).length > width[lane]) return { broken: `${lane} over its width at step ${step}`, asked, started };
    }
    if (new Set(running.map((j) => j.session)).size !== running.length) return { broken: `one session twice at step ${step}`, asked, started };
    // Nothing left waiting that could start: a queued fold waits for its lane, or for an earlier fold of its session.
    for (const [index, waiting] of queued.entries()) {
      const laneBusy = running.filter((j) => j.lane === waiting.lane).length >= width[waiting.lane];
      const sessionBusy = [...running, ...queued.slice(0, index)].some((j) => j.session === waiting.session);
      if (!laneBusy && !sessionBusy) return { broken: `fold ${waiting.id} left waiting at step ${step}`, asked, started };
    }
  }
  return { broken: null, asked, started };
}

describe('which folds the fold process starts', () => {
  it('keeps every rule however asks and finishes interleave', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const width = { open: 1 + (seed % 3), index: 1 + (seed % 2) };
      const { broken, asked, started } = simulate(seed, width);
      expect(broken, `seed ${seed}`).toBeNull();
      // A session's folds start in the order asked.
      for (const session of new Set(asked.map((j) => j.session))) {
        const order = started.filter((j) => j.session === session).map((j) => j.id);
        expect(order).toEqual(asked.filter((j) => j.session === session).map((j) => j.id).slice(0, order.length));
      }
    }
  });

  it('an open never waits for the index', () => {
    const indexing = job(1, 'big', 'index');
    expect(startable([job(2, 'other', 'open')], [indexing], ONE).map((j) => j.id)).toEqual([2]);
    // Behind other opens it waits; behind its own session's fold too.
    expect(startable([job(3, 'third', 'open')], [indexing, job(2, 'other', 'open')], ONE)).toEqual([]);
    expect(startable([job(4, 'big', 'open')], [indexing], ONE)).toEqual([]);
  });

  it('a fold held behind its own session lets the next of its lane go first', () => {
    const queued = [job(2, 'big', 'open'), job(3, 'small', 'open')];
    expect(startable(queued, [job(1, 'big', 'index')], ONE).map((j) => j.id)).toEqual([3]);
  });

  it('a lane two wide runs two of its folds, of different sessions', () => {
    const queued = [job(2, 'a', 'open'), job(3, 'a', 'open'), job(4, 'b', 'open'), job(5, 'c', 'open')];
    expect(startable(queued, [job(1, 'big', 'index')], { open: 2, index: 1 }).map((j) => j.id)).toEqual([2, 4]);
  });

  it('starts one of each lane at once from idle, the first asked of each', () => {
    const queued = [job(1, 'a', 'index'), job(2, 'b', 'index'), job(3, 'c', 'open'), job(4, 'd', 'open')];
    expect(startable(queued, [], ONE).map((j) => j.id)).toEqual([1, 3]);
  });
});
