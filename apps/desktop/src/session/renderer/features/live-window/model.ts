import type {
  LiveWindowAction, LiveWindowContext, LiveWindowPresentation, LiveWindowSnapshot, LiveWindowSource,
} from './types';

type Entry = { context: LiveWindowContext; sources: readonly LiveWindowSource[]; presentation: LiveWindowPresentation; operating: boolean; opened: boolean };
const EMPTY: LiveWindowSnapshot = Object.freeze({ context: null, presentation: null, sources: [], source: null, headerSource: null, visible: false, operating: false, connected: true });
const ratio = (value: number) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
const key = (context: LiveWindowContext) => JSON.stringify([context.conversationId, context.deviceId, context.sessionId, context.agentId]);
const initial = (): LiveWindowPresentation => ({
  mode: 'closed', selectedSourceId: null, controlsRevealed: false, orientation: 'portrait',
  small: { corner: 'top-right' }, dock: { edge: 'right', ratio: .34 }, dismissedSourceIds: [],
});
const sameSource = (a: LiveWindowSource, b: LiveWindowSource) => a.id === b.id && a.kind === b.kind
  && a.deviceId === b.deviceId && a.sessionId === b.sessionId && a.agentId === b.agentId && a.title === b.title
  && a.status === b.status && a.activity === b.activity && a.size?.width === b.size?.width && a.size?.height === b.size?.height;
const sameSources = (a: readonly LiveWindowSource[], b: readonly LiveWindowSource[]) =>
  a.length === b.length && a.every((source, index) => sameSource(source, b[index]!));
const bound = (context: LiveWindowContext, source: LiveWindowSource) => source.deviceId === context.deviceId
  && source.sessionId === context.sessionId && source.agentId === context.agentId;
const mostActive = (sources: readonly LiveWindowSource[]) => [...sources].sort((a, b) => (b.activity ?? 0) - (a.activity ?? 0))[0];

/** One instance belongs to one signed-in account and is cleared with that account's renderer lifetime. */
export class LiveWindowModel {
  private entries = new Map<string, Entry>();
  private active: string | null = null;
  private listeners = new Set<() => void>();
  private snapshot: LiveWindowSnapshot = EMPTY;

  readonly platform: 'desktop' | 'phone';
  constructor(platform: 'desktop' | 'phone', private readonly reselect?: (sourceId: string) => void) { this.platform = platform; }
  getSnapshot = (): LiveWindowSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };

  activate(context: LiveWindowContext | null): void {
    if (!context) { this.active = null; this.publish(); return; }
    const id = key(context), entry = this.entries.get(id);
    if (entry) entry.context = { ...context };
    else this.entries.set(id, { context: { ...context }, sources: [], presentation: initial(), operating: false, opened: false });
    this.active = id;
    this.publish();
  }

  /** A view adapter may update a hidden conversation without making it the active conversation. */
  observe(context: LiveWindowContext, incoming: readonly LiveWindowSource[]): void {
    const id = key(context);
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { context: { ...context }, sources: [], presentation: initial(), operating: false, opened: false };
      this.entries.set(id, entry);
    } else entry.context = { ...context };
    const accepted = context.privateAgentChat ? incoming.filter(source => bound(context, source) && !!source.id) : [];
    const next = accepted.map(source => ({ ...source, size: source.size && { ...source.size } }))
      .sort((a, b) => Number(a.kind === 'computer') - Number(b.kind === 'computer'));
    // The window outlives the turn: the person keeps the picture, and its input, after the agent stops.
    // Losing the device connection is not evidence that its run ended.
    const operating = next.some(source => source.status === 'operating');
    if (context.connected !== false) entry.operating = operating;
    const newcomers = next.filter(source => source.status === 'operating' && !entry!.presentation.dismissedSourceIds.includes(source.id)
      && !entry!.sources.some(old => old.id === source.id && old.status === 'operating'));
    const previousActivity = Math.max(0, ...entry.sources.map(source => source.activity ?? 0));
    const current = mostActive(next);
    if (!sameSources(entry.sources, next)) entry.sources = next;
    if (current && (current.activity ?? 0) > previousActivity) {
      entry.presentation = { ...entry.presentation, selectedSourceId: current.id };
    }
    if (context.privateAgentChat && newcomers.length && !entry.opened) {
      entry.opened = true;
      entry.presentation = { ...entry.presentation, mode: 'floating', selectedSourceId: current.id, controlsRevealed: false,
        dismissedSourceIds: entry.presentation.dismissedSourceIds.filter(sourceId => !newcomers.some(source => source.id === sourceId)) };
    }
    if (!next.some(source => source.id === entry!.presentation.selectedSourceId) && next.length) {
      entry.presentation = { ...entry.presentation, selectedSourceId: next[0]!.id };
    }
    if (!next.length && entry.presentation.mode !== 'closed') {
      entry.presentation = { ...entry.presentation, mode: 'closed', selectedSourceId: null, controlsRevealed: false };
    }
    if (id === this.active) this.publish();
  }

  dispatch(action: LiveWindowAction): void {
    const entry = this.active && this.entries.get(this.active);
    if (!entry || !entry.context.privateAgentChat) return;
    const before = entry.presentation, state = { ...before };
    const available = () => entry.sources.filter(source => !state.dismissedSourceIds.includes(source.id));
    const select = (id: string) => available().some(source => source.id === id);
    switch (action.type) {
      case 'toggle-window': {
        const open = state.mode !== 'closed' && available().length > 0;
        state.mode = open ? 'closed' : 'floating'; state.controlsRevealed = false;
        if (!open) {
          state.dismissedSourceIds = [];
          state.selectedSourceId = mostActive(entry.sources)?.id ?? null;
        }
        entry.opened = true;
        break;
      }
      case 'reveal': state.controlsRevealed = action.shown; break;
      case 'set-orientation': if (this.platform === 'phone') state.orientation = action.orientation; break;
      // Desktop has no enlarged window: the source's own tab is where the person operates it.
      case 'enlarge': if (this.platform === 'phone' && state.mode !== 'closed') { state.mode = 'enlarged'; state.controlsRevealed = false; } break;
      case 'minimize': if (state.mode !== 'closed') { state.mode = 'floating'; state.controlsRevealed = false; } break;
      case 'close':
        if (!action.kind) state.mode = 'closed';
        state.dismissedSourceIds = entry.sources.filter(source => !action.kind || source.kind === action.kind || !select(source.id)).map(source => source.id);
        break;
      case 'show-from-tool': {
        const source = entry.sources.find(source => !action.kind || source.kind === action.kind);
        if (!source) return;
        state.dismissedSourceIds = state.dismissedSourceIds.filter(id => id !== source.id);
        state.selectedSourceId = source.id; state.mode = 'floating'; state.controlsRevealed = false; entry.opened = true; break;
      }
      case 'select-source':
        if (!select(action.sourceId)) return;
        state.selectedSourceId = action.sourceId; break;
      case 'position': state.small = { ...action.small,
        ...(action.small.x === undefined ? {} : { x: ratio(action.small.x) }),
        ...(action.small.y === undefined ? {} : { y: ratio(action.small.y) }),
        ...(action.small.width === undefined || !(action.small.width > 0) ? {} : { width: action.small.width }) }; break;
      case 'dock': case 'move-dock':
        if (this.platform === 'phone') {
          state.dock = { edge: action.edge, ratio: ratio(action.ratio) };
          if (action.type === 'dock') state.mode = 'docked';
        }
        break;
      case 'undock': if (this.platform === 'phone' && state.mode === 'docked') state.mode = 'floating'; break;
    }
    if (JSON.stringify(before) !== JSON.stringify(state)) {
      entry.presentation = state;
      this.publish();
    }
    // An explicit request can retry a picture even when it also changes selection or hides controls.
    if ((action.type === 'show-from-tool' || action.type === 'select-source') && state.selectedSourceId) this.reselect?.(state.selectedSourceId);
  }

  clear(): void { this.entries.clear(); this.active = null; this.publish(); }

  private publish(): void {
    const entry = this.active && this.entries.get(this.active);
    if (!entry) {
      if (this.snapshot === EMPTY) return;
      this.snapshot = EMPTY;
    } else {
      const { context, presentation } = entry;
      const headerSource = context.shown && context.privateAgentChat ? mostActive(entry.sources) ?? null : null;
      const sources = entry.sources.filter(source => !presentation.dismissedSourceIds.includes(source.id));
      const source = sources.find(candidate => candidate.id === presentation.selectedSourceId) ?? sources[0] ?? null;
      const visible = context.shown && context.privateAgentChat && !!source && presentation.mode !== 'closed';
      const next: LiveWindowSnapshot = { context, presentation, sources, source, visible, headerSource,
        connected: context.connected !== false, operating: context.connected !== false && headerSource?.status === 'operating' };
      if (JSON.stringify(next) === JSON.stringify(this.snapshot)) return;
      this.snapshot = next;
    }
    for (const listener of this.listeners) listener();
  }
}
