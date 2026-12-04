import { HOST_PROMPT_HASH } from '@gugu/session-core/acp/native-prompt';
import { restoreNativePrompt, type HostPromptReceipts } from '@gugu/session-core/session-record';
import type { DisplayStore, DisplayTurn } from '@gugu/session-core/session-record/display-contract';

const receiptsByStore = new WeakMap<DisplayStore, HostPromptReceipts>();

export function bindDisplayReceipts(store: DisplayStore, lookup: HostPromptReceipts): void {
  receiptsByStore.set(store, lookup);
}

export function displayReceiptLookup(store: DisplayStore): HostPromptReceipts {
  return receiptsByStore.get(store) ?? unavailable;
}

function unavailable(): undefined { return undefined; }

/** The recorded body and its identity stay immutable; the host's text, files and comments are a read-time projection. */
export function displayTurnWithReceipts(row: DisplayTurn, lookup: HostPromptReceipts): DisplayTurn {
  if (!row.nativePromptItems?.length) return row;
  const native = new Set(row.nativePromptItems);
  let changed = false;
  const items = row.turn.items.map((item, at) => {
    if (item.kind !== 'message' || !native.has(at)) return item;
    const digest = item._meta?.[HOST_PROMPT_HASH];
    const kept = typeof digest === 'string' ? lookup(digest) : undefined;
    if (!kept) return item;
    changed = true;
    return restoreNativePrompt(item, kept);
  });
  return changed ? { ...row, turn: { ...row.turn, items } } : row;
}
