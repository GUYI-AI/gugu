// The session-page test hooks, split out of main.ts: the TEST-ONLY `globalThis.__guguEmdashTestHooks` object that a
// session-page fusion e2e drives through Playwright's app.evaluate. main.ts keeps the GUGU_SESSION_TEST_HOOKS check
// and calls this at the same point inside app.whenReady's `if (emdash)`, so the env is read at the same moment.
import { createAgent } from '@gugu/core'
import {
  clearSessionpageSessionIntegrationOverridesForTest,
  setSessionpageSessionIntegrationOverrideForTest,
} from '@gugu/session-plugins/agents'
import { readAgentInboxBatchAuditForTest } from '@gugu/core/local/agent/agentInboxReader'
import { emdashAgentRegistry } from './sessionpage/emdash-agent-registry'
import { opencodeServeAttachSessionDelivery } from './sessionpage/opencode-serve-attach-delivery'
import {
  clearLocalSessionDeliveryFailuresForTest,
  clearLocalSessionInjectionAuditForTest,
  localSessionDeliveryTarget,
  readLocalSessionInjectionAuditForTest,
  readLocalSessionDeliveryFailuresForTest,
} from './sessionpage/local-session-delivery'
import type { AgentEvent } from '../src/session/shared/core/agents/agentEvents'
import type { buildDeviceSessionpageBridge } from './device-sessionpage-bridge'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')

/** What the test hooks read from main.ts and from app.whenReady's `if (emdash)` block. */
export interface SessionTestHooksDeps {
  /** The callback's `const emdash`, loaded before this point and never reassigned. */
  emdash: EmdashBridgeModule
  /** main.ts's function declaration; called each time a test invokes injectViaWrappedBridge, as before. */
  createDeviceSessionpageBridge: () => ReturnType<typeof buildDeviceSessionpageBridge>
}

export function installSessionTestHooks(deps: SessionTestHooksDeps): void {
  const { emdash, createDeviceSessionpageBridge } = deps
  const testHooksTarget = globalThis as unknown as { __guguEmdashTestHooks?: unknown }
  testHooksTarget.__guguEmdashTestHooks = {
    readAgentInboxBatchAudit: () => readAgentInboxBatchAuditForTest(),
    injectEmdashPromptDetached: (sessionId: string, text: string, opts?: { steerIfBusy?: boolean }) =>
      emdash.injectEmdashPromptDetached(sessionId, text, opts),
    exportEmdashRawAcpLog: (sessionId: string) =>
      emdash.exportEmdashRawAcpLog(sessionId),
    emdashSessionSummaries: () => emdash.emdashSessionSummaries(),
    // otty e2e — deliver a real AgentEvent into the real pipeline (see embedded-boot).
    // 测试钩子转发的是不透明的 IPC 输入,形状由 e2e 自己保证(env-gated,生产不暴露)。
    emitSessionpageAgentEventForTest: (event: unknown) => emdash.emitSessionpageAgentEventForTest(event as AgentEvent),
    registerEmdashAgent: (reg: { guguAgentUserId: string; sessionId: string }) =>
      emdashAgentRegistry.registerEmdashAgent(reg),
    unregisterEmdashAgent: (guguAgentUserId: string) =>
      emdashAgentRegistry.unregister(guguAgentUserId),
    // #3816 — only the built black-box harness may fault the selected sessionpage cell. The actual
    // sendMessage/local-session path remains untouched; this changes only the main-process resolver.
    setSessionpageIntegrationOverride: (input: {
      providerId: string
      surface: 'acp' | 'tui'
      identity?: 'addressable' | 'none'
      messageTransport?: 'router' | 'local-session' | 'none'
    }) => setSessionpageSessionIntegrationOverrideForTest(input),
    clearSessionpageIntegrationOverrides: () => clearSessionpageSessionIntegrationOverridesForTest(),
    localSessionInjectionAudit: () => readLocalSessionInjectionAuditForTest(),
    clearLocalSessionInjectionAudit: () => clearLocalSessionInjectionAuditForTest(),
    localSessionDeliveryFailures: () => readLocalSessionDeliveryFailuresForTest(),
    clearLocalSessionDeliveryFailures: () => clearLocalSessionDeliveryFailuresForTest(),
    // Test-only read surface for black-box session-TUI delivery diagnostics. This deliberately exposes
    // only the selected identity/conversation mapping; production has no global probe.
    localSessionDeliveryOwner: (input: { agentUserId: string; sessionId?: string }) => ({
      liveSessionId: localSessionDeliveryTarget.boundSessionIdByAgent(input.agentUserId),
      deliveryKeyForSession: input.sessionId
        ? localSessionDeliveryTarget.deliveryKeyForSession?.(input.sessionId) ?? null
        : null,
      emdashBindings: emdashAgentRegistry.listBindingsForTest()
        .filter((binding) => binding.guguAgentUserId === input.agentUserId)
        .map((binding) => ({ sessionId: binding.sessionId })),
      opencodeServeAttachBinding: (() => {
        const sessionId = opencodeServeAttachSessionDelivery.boundSessionIdByAgent(input.agentUserId)
        return sessionId
          ? {
              sessionId,
              deliveryKeyForSession: opencodeServeAttachSessionDelivery.deliveryKeyForSession?.(sessionId) ?? null,
            }
          : null
      })(),
    }),
    // Write a local roster record (GUGU_HOME/agents) so a service-role-created agent's real
    // agent.deliver passes the dispatcher's findLocalAgentByGuguUserId gate and reaches the
    // session-page bridge without dispatching an on-device agent.create command. Test-only.
    createLocalAgentRecord: (rec: { gugu_user_id: string; name: string; agent_type: string; path: string }) =>
      createAgent(
        { name: rec.name, agent_type: rec.agent_type, path: rec.path, gugu_user_id: rec.gugu_user_id, prompt: '' },
        process.env,
      ),
    // Invoke the real session-page bridge directly so the negative beat can deterministically assert
    // fail-loud behavior for an agent with no live local session-page runtime.
    injectViaWrappedBridge: async (input: { agentUserId: string; text: string }) => {
      const bridge = createDeviceSessionpageBridge()
      if (!bridge.injectAgentInbox) throw new Error('session-page bridge has no injection entry')
      return bridge.injectAgentInbox({ agentUserId: input.agentUserId, text: input.text })
    },
  }
}
