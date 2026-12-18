import { SESSIONPAGE_PLATFORM_CATALOG_CHANNEL, SESSIONPAGE_PLATFORM_RETRY_CHANNEL } from '../../core/agents/platform-model';
import { SESSIONPAGE_SESSION_RELOAD_CHANNEL } from '../../core/agents/session-reload';
import { AGENT_CONTEXT_CHANNEL, AGENT_HOLDING_CHANNEL, OPEN_AGENT_FILE_CHANNEL, SESSION_SHELL_CHANNELS } from './shell-port';

/**
 * The shell's handlers that speak for the machine holding the sessions (platform model catalog, session reload, the
 * session identity port): they look at that machine's sessions and sign-in. Another computer asks them over its device
 * link (device-session-host.ts), and a window whose accounts run in their own processes asks its account's process
 * (account-process-host-bridge.ts). Share card, feedback and boot failure stay with the computer showing the page.
 */
export const MACHINE_SHELL_CHANNELS: ReadonlySet<string> = new Set([
  SESSIONPAGE_PLATFORM_CATALOG_CHANNEL,
  SESSIONPAGE_PLATFORM_RETRY_CHANNEL,
  SESSIONPAGE_SESSION_RELOAD_CHANNEL,
  SESSION_SHELL_CHANNELS.agentCard,
  SESSION_SHELL_CHANNELS.agentNames,
  SESSION_SHELL_CHANNELS.ensureAgentAddress,
  SESSION_SHELL_CHANNELS.sessionPeers,
  SESSION_SHELL_CHANNELS.birthGroupJoin,
  SESSION_SHELL_CHANNELS.retryBirthGroupJoin,
  AGENT_HOLDING_CHANNEL,
  AGENT_CONTEXT_CHANNEL,
  OPEN_AGENT_FILE_CHANNEL,
]);
