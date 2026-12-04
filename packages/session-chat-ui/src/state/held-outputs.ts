import { createSignal } from 'solid-js';

/** The whole output of a tool whose large output the transcript left in the session record (`outputRecord`). */
export type ToolOutputRead = { outputText?: string; rawOutput?: string };

/** What this conversation knows of a held output: read when its card is opened. */
export type HeldOutputState =
  | { kind: 'reading' }
  | ({ kind: 'read' } & ToolOutputRead)
  /** The session record it was in was replaced or removed. */
  | { kind: 'gone' }
  | { kind: 'failed' };

export type HeldOutputs = ReturnType<typeof createHeldOutputs>;

/**
 * Held outputs, read when their card is opened. One version for the whole map: a read lands once per opened card, and
 * the committed tier rebuilds when it does (ChatRoot `committedBuild`), as it does when a card is opened.
 */
export function createHeldOutputs() {
  const reads = new Map<string, HeldOutputState>();
  const [version, setVersion] = createSignal(0);
  const set = (id: string, state: HeldOutputState) => {
    reads.set(id, state);
    setVersion(value => value + 1);
  };
  return {
    version,
    get(id: string): HeldOutputState | undefined {
      version();
      return reads.get(id);
    },
    /** Reads one held output once; a failed read is read again the next time its card is opened. */
    async load(id: string, read: (id: string) => Promise<ToolOutputRead | 'record-gone'>): Promise<void> {
      const known = reads.get(id);
      if (known && known.kind !== 'failed') return;
      set(id, { kind: 'reading' });
      try {
        const result = await read(id);
        set(id, result === 'record-gone' ? { kind: 'gone' } : { kind: 'read', ...result });
      } catch {
        set(id, { kind: 'failed' });
      }
    },
  };
}

type Node = { id: string; outputRecord?: unknown; children?: readonly Node[] };

/** The item with this id is a tool whose large output stayed in the session record. */
export function holdsOutput(turns: readonly { items: readonly unknown[] }[], id: string): boolean {
  const find = (items: readonly Node[]): Node | undefined => {
    for (const item of items) {
      if (item.id === id) return item;
      const child = item.children && find(item.children);
      if (child) return child;
    }
  };
  for (let index = turns.length - 1; index >= 0; index--) {
    const item = find(turns[index].items as readonly Node[]);
    if (item) return item.outputRecord !== undefined;
  }
  return false;
}
