/**
 * A queue per key: one key's tasks run one after another, a failed task does not stop the next one, and a key is
 * forgotten once its last task settles. Every call makes its own queue. ⚠️ Two queues whose tasks nest (a journal
 * append inside a notification commit) must stay two queues: sharing one, the inner task would wait on the outer.
 */
export function keyedSerialQueue(): <T>(key: string, session: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, session: () => Promise<T>): Promise<T> => {
    const next = (tails.get(key) ?? Promise.resolve()).then(session, session);
    const tail = next.then(() => undefined, () => undefined);
    tails.set(key, tail);
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    return next;
  };
}
