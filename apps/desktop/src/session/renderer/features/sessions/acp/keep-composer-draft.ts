import { reaction, runInAction } from 'mobx';
import type { RefObject } from 'react';
import type { PromptEditorRef } from '@gugu/session-ui/react/components';
import { clearCapturedNativeDraft, moveNativeDraft, nativeDraftSnapshot, settledNativeSeed, subscribeNativeOfflineDraft, writeNativeOfflineDraft } from '@/lib/nativeOfflineDraft';
import { state as sessionInputs } from '@/lib/outbox/kinds/sessionInput';
import type { AcpChatStore } from './acp-chat-store';

// `own` is the saved version this composer last wrote itself: a row another writer put there, even with the same words,
// is not the editor's to trim.
type Binding = { account: string; machine: string | null; saved: ReturnType<typeof nativeDraftSnapshot>; own?: ReturnType<typeof nativeDraftSnapshot> };
const bindings = new WeakMap<AcpChatStore, Binding>();

function projectText(store: AcpChatStore, text: string) {
  if (text !== store.draftText) store.setDraftText(text);
  store.draftAwaitingSlot = false;
}

/** Settles the slot a binding starts from. True when the saved version is this composer's own writing. */
function takeSlot(store: AcpChatStore, previous: Binding | undefined, account: string, machine: string | null): boolean {
  const id = store.runtimeSessionId;
  const saved = nativeDraftSnapshot(machine, id);
  if (previous && previous.account !== account) {
    runInAction(() => { store.draftText = ''; });
    return false;
  }
  if (previous && previous.machine !== machine && previous.saved &&
      previous.saved === nativeDraftSnapshot(previous.machine, id) && !saved) {
    // Changing the owner corrects the address, not the version the outbox is waiting for.
    moveNativeDraft(previous.machine, machine, id, previous.saved);
    return previous.own === previous.saved;
  }
  if (store.draftAwaitingSlot ||
      (!previous && !saved && store.draftText && !settledNativeSeed(machine, id)?.(store.draftText))) {
    writeNativeOfflineDraft(machine, id, store.draftText, store.draftSubmissionId);
    return true;
  }
  return previous?.machine === machine && previous.own === saved;
}

/** The durable row is authoritative even while hidden. Only an edit, never showing a pane, publishes text. */
export function keepComposerDraft(store: AcpChatStore, machine: string | null | undefined, account: string | null) {
  const own = sessionInputs();
  if (store.isTransient || !account || own.accountId !== account || !own.valid() || machine === undefined) return;
  const id = store.runtimeSessionId;
  const previous = bindings.get(store);
  const read = () => nativeDraftSnapshot(machine, id);
  const current = () => own.accountId === account && own.valid();
  const wrote = takeSlot(store, previous, account, machine);
  const binding: Binding = { account, machine, saved: read(), ...(wrote ? { own: read() } : {}) };
  bindings.set(store, binding);
  const project = () => {
    binding.saved = read();
    store.isSettledSeed = settledNativeSeed(machine, id);
    projectText(store, binding.saved?.text ?? '');
  };
  project();
  const unsubscribe = subscribeNativeOfflineDraft(() => {
    if (current() && read() !== binding.saved) project();
  });
  const stop = reaction(() => store.draftText, text => {
    if (!current() || text === (read()?.text ?? '')) return;
    writeNativeOfflineDraft(machine, id, text);
    binding.own = read();
  });
  return () => { unsubscribe(); stop(); };
}

/**
 * An acknowledgement targets the submitted version, not the editor that happens to be mounted. `release` ends the
 * capture of a send that was never accepted.
 */
export function captureComposerDraft(store: AcpChatStore, editorRef: RefObject<PromptEditorRef | null>) {
  const editor = editorRef.current;
  const revision = store.draftSubmissionId;
  const binding = bindings.get(store);
  const submitted = binding?.saved ?? revision;
  const account = binding?.account ?? sessionInputs().accountId;
  const id = store.runtimeSessionId;
  // Words typed after Enter, before the outbox accepts (often the next pinyin already composing), change the draft's
  // version. The editor follows the sent words; they come off the draft only while nobody touched them and the saved
  // version is still one this composer wrote. The later words stay.
  const owned = () => {
    const now = bindings.get(store);
    return !now || (!!now.own && nativeDraftSnapshot(now.machine, id) === now.own);
  };
  let accepted = false, closed = false;
  let gone: { rest: string; whole: string; revision: string } | null = null;
  // The editor went before the words came off: settle the store and the saved row on acceptance, unless the draft
  // changed since (a new edit renews the revision) or another writer owns it.
  const settleGone = () => {
    if (!gone || !accepted || closed) return;
    const { rest, whole, revision: at } = gone;
    gone = null;
    if (store.draftSubmissionId !== at || store.draftText !== whole || !owned()) return;
    projectText(store, rest);
    const now = bindings.get(store);
    if (!now || !sessionInputs().valid() || (nativeDraftSnapshot(now.machine, id)?.text ?? '') === rest) return;
    writeNativeOfflineDraft(now.machine, id, rest);
    now.own = nativeDraftSnapshot(now.machine, id);
  };
  // Recorded after the teardown, whose last flush of a composition reports the draft once more.
  const sent = editor?.followSent((rest, whole) => setTimeout(() => {
    gone = { rest, whole, revision: store.draftSubmissionId };
    settleGone();
  })) ?? null;
  const keepLaterWords = () => {
    accepted = true;
    settleGone();
    if (!sent) return;
    // The editor no longer shows this draft (it changed elsewhere, as an offline writer's text in a hidden pane): keep it.
    if (editorRef.current !== editor || editor?.getText() !== store.draftText) sent.release();
    else sent.drop(owned);
  };
  const release = () => { closed = true; sent?.release(); };
  return Object.assign(() => {
    const current = bindings.get(store);
    const target = binding ?? (current?.account === account ? current : undefined);
    if (target && (typeof submitted !== 'string' || target.saved) &&
        !clearCapturedNativeDraft(target.account, target.machine, id, submitted)) { keepLaterWords(); return; }
    if (revision === store.draftSubmissionId && current?.account === binding?.account) { release(); projectText(store, ''); }
    else if (current?.account === binding?.account) keepLaterWords();
    else release();
    if (editor && editorRef.current === editor && !store.draftText) editor.clear();
  }, { release });
}
