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
 * first, whichever account wrote it. Per-conversation entries are capped, so the store no longer grows with the number of chats. 256 KB is read in about
 * 2 ms by the first synchronous call of a fresh renderer (measured on Electron's sendSync, gpu rig 11-15).
 */

interface ViewStateModel {
  name: string;
  match: RegExp;
  maxEntries: number;
  /** All of this model's entries together, serialized. */
  maxBytes: number;
}

// View-state table entries are `view:<account>/<conversation>/<panel>` (lib/viewStateTable). A chat strip is about 500
// bytes a pane plus 150-300 a tab.
// The workspace layout (what is laid out where) is not a cache: it is never evicted by size or count. Its entries go when
// what they describe goes (a chat left, a session archived). Reference build B only — the delivered change is A.
const LAYOUT = Number.POSITIVE_INFINITY;

const VIEW_STATE_MODELS: readonly ViewStateModel[] = [
  { name: 'navigation', match: /^navigation$/, maxEntries: 1, maxBytes: LAYOUT },
  // Grows with the projects and sessions shown in the sidebar (their order), hence the room.
  { name: 'sidebar', match: /^sidebar$/, maxEntries: 1, maxBytes: LAYOUT },
  // `projectRoot:` since migration 0063 (`project:<id>` is a project group's chat id); the old match took nothing.
  { name: 'project view', match: /^projectRoot:[^:]+$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  { name: 'task view', match: /^session:[^:]+$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  { name: 'task tabs', match: /^session:.+:tabs$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  { name: 'chat tabs', match: /^chat:.+:tabs$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  // The largest share: an unsent draft is the costliest thing to lose. One may run to about 96 000 characters.
  { name: 'draft', match: /^view:.*\/draft$/, maxEntries: 32, maxBytes: 96 * 1024 },
  { name: 'reading position', match: /^view:.*\/reading:.*$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  { name: 'members panel', match: /^view:.*\/members$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  { name: 'details pages', match: /^view:.*\/(?:details-pages|topic-details)$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  { name: 'changes folds', match: /^view:.*\/changes-folds:[a-z]+$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  // A key with its account and chat ids is about 120 characters: some 30 fit.
  { name: 'last mention', match: /^view:.*\/mention-recall$/, maxEntries: 32, maxBytes: 4 * 1024 },
  // A row hidden from the list on this device (useLocalConversationHiding): key and activity mark about 130 characters.
  // Over the cap the oldest hide drops and its row is listed again.
  { name: 'hidden row', match: /^view:.*\/hidden$/, maxEntries: 128, maxBytes: 20 * 1024 },
  { name: 'recent tools', match: /^view:.*\/recent-tools$/, maxEntries: 24, maxBytes: 4 * 1024 },
  { name: 'recent searches', match: /^view:.*\/search-recent$/, maxEntries: 32, maxBytes: 4 * 1024 },
  // Per account: which blocks are on screen (bounded by the screen's block count).
  { name: 'screen layout', match: /^view:[^/]*\/\/screen$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  { name: 'block windows', match: /^view:[^/]*\/\/aux-windows$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  { name: 'app placement', match: /^view:[^/]*\/\/app-placement$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  // Each account's entry is trimmed to 2.8 KB (tab-placement-memory): two accounts fit.
  { name: 'tab placement', match: /^view:[^/]*\/\/tab-placement$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  { name: 'participant panes', match: /^view:[^/]*\/\/participant-panes$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
  { name: 'recent tasks', match: /^view:[^/]*\/\/recent-tasks$/, maxEntries: 2, maxBytes: 2 * 1024 },
  // #3973 The level each session last ran at, and gugu-dev#1579 the level picked in it (last-live-effort.ts): 16 sessions
  // of about 50 characters each. Before `interface`, which their keys also match, so they never crowd out the pane widths.
  { name: 'last live effort', match: /^view:[^/]*\/\/ui:(?:last-live|picked)-effort$/, maxEntries: 2, maxBytes: 1024 },
  // Small settings of the interface itself: pane widths, folds, which side panel is open, a preview's zoom.
  { name: 'interface', match: /^view:[^/]*\/[^/]*\/ui:[^/]+$/, maxEntries: LAYOUT, maxBytes: LAYOUT },
];

export function viewStateModelOf(key: string): ViewStateModel | null {
  return VIEW_STATE_MODELS.find((model) => model.match.test(key)) ?? null;
}
