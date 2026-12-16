import type { CommandId } from '@renderer/lib/hooks/useKeyboardShortcuts';

export type AppCommand = ({ id: CommandId; label?: string } | { id: `extension:${string}`; label: string }) & {
  description?: string;
  /**
   * When false the palette hides the command and the hotkey dispatcher skips
   * it, falling through to the next scope.
   * Defaults to true when omitted.
   */
  enabled?: boolean;
  /**
   * When true the command is excluded from the command palette UI but still
   * dispatched by the hotkey system. Use for navigation shortcuts that are
   * handled by dedicated UI controls and would be redundant in the palette.
   */
  hideFromPalette?: boolean;
  execute: (session?: { projectId: string; sessionId: string }) => void;
}

export interface CommandProvider {
  scopeId: ScopeId;
  /** 'shell' = drawn by the gugu shell, outside the task page: it keeps answering while the task page is hidden. */
  surface?: 'shell';
  /** Scoped to the last content surface in the requesting document. */
  isActive?: (element: HTMLElement | null) => boolean;
  /** The requesting document also identifies a pop-out when the native menu supplies no DOM event. */
  getCommands(doc?: Document, event?: KeyboardEvent): AppCommand[];
}

/**
 * Higher numeric value = more specific (innermost) scope.
 * Dispatch walks from highest to lowest and calls the first enabled handler.
 */
export const SCOPE_LEVELS = {
  app: 0,
  project: 1,
  session: 2,
  'session-sub': 3,
} as const;

export type ScopeId = keyof typeof SCOPE_LEVELS;
