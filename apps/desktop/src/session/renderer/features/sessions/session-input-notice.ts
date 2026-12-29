import { createElement, Fragment, useEffect, useRef, type ReactNode } from 'react';
import { dismissNotice, notify, type Notice } from '@/lib/notices';
import { log } from '@renderer/utils/logger';

export type SessionInputNotice = Pick<Notice, 'title' | 'tier' | 'action'> & {
  /** Drawn inside the folded detail below, so it is the words themselves (the composer re-sends on every render). */
  description?: ReactNode;
  /** Diagnostic only: never forwarded to NoticeHost. */
  diagnostic?: unknown;
  /** The raw reason, shown folded under `description` for a person who wants it (gugu-dev#1822). */
  detail?: { label: string; text: string };
  /** A concrete creation result can be more precise than a cached catalog warning. */
  priority?: number;
  inheritAction?: boolean;
  /** The failure being reported. A dismissal holds only for it: a different one after a retry shows again. */
  attempt?: unknown;
};

function describe(spec: SessionInputNotice): Notice['description'] {
  if (!spec.detail) return spec.description;
  return createElement(Fragment, null, spec.description,
    createElement('details', { className: 'gugu-notice-card-detail' },
      createElement('summary', null, spec.detail.label),
      createElement('pre', null, spec.detail.text)));
}

type Entry = { owners: Map<symbol, SessionInputNotice | null>; diagnostics: Map<symbol, string>; shown?: string };
/** Composers reading the same resource share its notice and dismissal. */
const entries = new Map<string, Entry>();

function entry(key: string): Entry {
  const existing = entries.get(key);
  if (existing) return existing;
  const value: Entry = { owners: new Map(), diagnostics: new Map() };
  entries.set(key, value);
  return value;
}

function presentation(value: Entry) {
  const active = [...value.owners.values()].filter((spec): spec is SessionInputNotice => !!spec)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || Number(!!b.action) - Number(!!a.action));
  const spec = active[0];
  const action = spec?.action ?? (spec?.inheritAction === false ? undefined : active.find(item => item.action)?.action);
  return { spec, action };
}

function show(key: string, value: Entry): void {
  const { spec, action } = presentation(value);
  if (!spec) return;
  const signature = JSON.stringify([spec.title, spec.description, spec.detail?.text, spec.tier, action?.label]);
  if (value.shown === signature) return;
  value.shown = signature;
  notify({
    key, title: spec.title, description: describe(spec), tier: spec.tier ?? 'error',
    action: action && { label: action.label, onClick: () => presentation(value).action?.onClick() },
    ongoing: true,
  });
}

/**
 * Take down the card this run raised, as over. With nothing raised there is nothing to say: several producers pass
 * `null` before their read has answered, so a card closed in an earlier run stays closed.
 */
function dismissRaised(key: string, value: Entry): void {
  if (value.shown === undefined) return;
  value.shown = undefined;
  dismissNotice(key);
}

function attachNotice(key: string, owner: symbol) {
  entry(key).owners.set(owner, null);
  return () => {
    const value = entries.get(key);
    if (!value) return;
    value.owners.delete(owner);
    value.diagnostics.delete(owner);
    if ([...value.owners.values()].some(Boolean)) show(key, value);
    else dismissRaised(key, value);
  };
}

function updateNotice(key: string, owner: symbol, spec: SessionInputNotice | null | undefined) {
  if (spec === undefined) return;
  const value = entry(key);
  // A new attempt is a new failure: the old card is over (kept as history), the new one shows even if the old was closed.
  if (spec?.attempt !== undefined && spec.attempt !== value.owners.get(owner)?.attempt && value.owners.get(owner)?.attempt !== undefined) {
    value.shown = undefined;
    dismissNotice(key);
  }
  value.owners.set(owner, spec);
  if (!spec && ![...value.owners.values()].some(Boolean)) {
    dismissRaised(key, value);
    entries.delete(key);
    return;
  }
  if (spec) {
    const diagnostic = JSON.stringify(spec.diagnostic);
    if (diagnostic !== undefined && diagnostic !== value.diagnostics.get(owner)) {
      value.diagnostics.set(owner, diagnostic);
      log.error('Session input failure', { key, reason: spec.diagnostic });
    }
  }
  show(key, value);
}

/** null = no failure to report; undefined = still reading (the card stays as it is). */
export function useSessionInputNotice(key: string, spec: SessionInputNotice | null | undefined): void {
  const owner = useRef(Symbol('session-input-notice'));
  useEffect(() => attachNotice(key, owner.current), [key]);
  useEffect(() => { updateNotice(key, owner.current, spec); });
}
