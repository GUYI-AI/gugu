/**
 * Every kind of view-state entry that reaches the disk, with its caps (client state model: a persisted model declares its
 * limits). The whole store is handed to the renderer synchronously before its first frame.
 *
 * maxBytes bounds a model's entries together (key plus serialized value, in UTF-16 units), not each one: a single entry
 * may use all of it (one long draft is kept whole). Over maxEntries or maxBytes, a model drops its least recently written
 * entries until it fits. An entry larger than maxBytes on its own is not stored: it is logged once, stays in memory, and
 * its last stored copy stays. A key no model claims is refused: a new persisted entry declares its caps here first.
 *
 * Kinds are capped per device, shared by every account on it: with several accounts the least recently written goes
 * first, whichever account wrote it. The workspace layout is the one uncapped model: it grows with the chats and sessions
 * that have a layout, and its nodes go when those do (lib/workspace/workspace.ts). 256 KB is read in about 2 ms by the
 * first synchronous call of a fresh renderer (measured on Electron's sendSync, gpu rig 11-15).
 */

interface ViewStateModel {
  name: string;
  match: RegExp;
  maxEntries: number;
  /** All of this model's entries together, serialized. */
  maxBytes: number;
}

// View-state table entries are `view:<account>/<conversation>/<panel>` (lib/viewStateTable): history and unsaved work,
// capped. Layout is not here: it is the workspace's (one model below, uncapped).
const VIEW_STATE_MODELS: readonly ViewStateModel[] = [
  // The largest share: an unsent draft is the costliest thing to lose. One may run to about 96 000 characters.
  { name: 'draft', match: /^view:.*\/draft$/, maxEntries: 32, maxBytes: 96 * 1024 },
  // A key with its account and chat ids is about 120 characters: some 30 fit.
  { name: 'last mention', match: /^view:.*\/mention-recall$/, maxEntries: 32, maxBytes: 4 * 1024 },
  // A row hidden from the list on this device (useLocalConversationHiding): key and activity mark about 130 characters.
  // Over the cap the oldest hide drops and its row is listed again.
  { name: 'hidden row', match: /^view:.*\/hidden$/, maxEntries: 128, maxBytes: 20 * 1024 },
  { name: 'unread reminder', match: /^view:.*\/unread-reminder$/, maxEntries: 256, maxBytes: 32 * 1024 },
  { name: 'recent tools', match: /^view:.*\/recent-tools$/, maxEntries: 24, maxBytes: 4 * 1024 },
  { name: 'recent searches', match: /^view:.*\/search-recent$/, maxEntries: 32, maxBytes: 4 * 1024 },
  { name: 'recent tasks', match: /^view:[^/]*\/\/recent-tasks$/, maxEntries: 2, maxBytes: 2 * 1024 },
  // Where each resource last opened (beside or separate): a recent list, not the layout. Each account's entry is trimmed
  // to 2.8 KB (tab-placement-memory): two accounts fit.
  { name: 'tab placement', match: /^view:[^/]*\/\/tab-placement$/, maxEntries: 2, maxBytes: 6 * 1024 },
  // #3973 The level each session last ran at, and gugu-dev#1579 the level picked in it (last-live-effort.ts): 16 sessions
  // of about 50 characters each.
  { name: 'last live effort', match: /^view:[^/]*\/\/ui:(?:last-live|picked)-effort$/, maxEntries: 2, maxBytes: 1024 },
  // A notice shown once per account (keyboard-update-notice).
  { name: 'seen notice', match: /^view:[^/]*\/\/ui:keyboard-regions-update$/, maxEntries: 8, maxBytes: 1024 },
  // The workspace layout, one entry per node (lib/workspace/workspace.ts): never evicted, it is not a cache. A node goes
  // when what it describes goes.
  { name: 'workspace', match: /^workspace:[^/]+\/.+$/, maxEntries: Number.POSITIVE_INFINITY, maxBytes: Number.POSITIVE_INFINITY },
];

export function viewStateModelOf(key: string): ViewStateModel | null {
  return VIEW_STATE_MODELS.find((model) => model.match.test(key)) ?? null;
}
