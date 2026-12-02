import type { ExtensionHostEvent } from '@shared/extensions/bridge-protocol';
import type { ExtensionCallerOrigin, SurfaceBinding } from '../extension-pages/bridge-host';
import type { DesktopFilePage } from '@main/core/extensions/app-files';

/**
 * Who calls (真源原则 13: where a page is only fills its context): one of the App's pages, its background page, or its
 * MCP program. The last two sit in no session, no chat and no tab. Every verb takes its target as a parameter, so the
 * three are answered by one `dispatch`; a verb only one of them has says so in its row (`VerbFacts.only`).
 */
export interface BridgeCaller extends ExtensionCallerOrigin {
  /** As the files code sees this call: which file it may open without a capability (`ctx.file`; a program's, handed). */
  filePage(args: Record<string, unknown>, resource?: boolean): DesktopFilePage;
  /** File scope as a resource container; only a program derives its authority from the named parameters. */
  resourcePage(args: Record<string, unknown>): DesktopFilePage | Promise<DesktopFilePage>;
  /** Where its events go (`filesChanged`). */
  hear(event: ExtensionHostEvent): void;
  /**
   * A program's verb made inside an agent's call to it (the frame names the call): that agent, a bare uuid — null when
   * gugu does not know which — and it works on chats only as that agent (`asCallingAgent`). Absent: in no agent's call.
   */
  callingAgent?: string | null;
  /** The task stamped by main for this exact program call; never read from the tool arguments. */
  callingSession?: string;
  /** Lifetime of this exact host-stamped program call, including task interruption. */
  signal?: AbortSignal;
  /** Upstream cancellation only; unlike signal, normal tool completion does not abort it. */
  interruption?: AbortSignal;
  /** A page's: whether its preload read the person's activation as the call left the page (`CallRefusalCaller`). */
  gesture?: boolean;
}

export type { SurfaceBinding };
