import type { SessionAppPageFileRef, SessionAppPageFilePayload } from './session-app-page-files';

/** Native page geometry, measured by the host. CSS page points scale by zoomFactor into bounds. */
export type SessionAppPagePresentation = {
  space: 'screen-dip';
  bounds: { x: number; y: number; width: number; height: number };
  clip: { x: number; y: number; width: number; height: number };
  zoomFactor: number;
  relativeTo: { windowId: string };
};

export type SessionAppPageEvent =
  | { watchId: string; type: 'message'; method: string; params: Record<string, unknown>; sessionId?: string }
  | { watchId: string; type: 'presentation'; presentation: SessionAppPagePresentation | null }
  | { watchId: string; type: 'closed'; reason: string };

export interface SessionAppPageHost {
  readonly pages?: {
    acquire(args: { watchId: string; url?: string; tab?: string }): Promise<{ id: string; title: string; url: string }>;
    send(args: { id: string; method: string; params?: Record<string, unknown>; sessionId?: string }): Promise<unknown>;
    maintain?(args: { id: string; method: string; params?: Record<string, unknown>; sessionId?: string }): Promise<unknown>;
    presentation?(args: { id: string }): Promise<SessionAppPagePresentation | null>;
    filePayloads?(args: { id: string; refs: readonly SessionAppPageFileRef[] }): Promise<SessionAppPageFilePayload[]>;
    release(args: { id: string; close?: boolean }): Promise<void>;
    mount(args: { id: string; rect: { x: number; y: number; width: number; height: number } }): Promise<void>;
    unmount(args: { id: string }): Promise<void>;
  };
  onTaskPage?(handler: (event: SessionAppPageEvent) => void): () => void;
  /** The App page's own error report (its console in 咕咕's diagnostics). */
  reportError?(message: string): Promise<void>;
}
