// @vitest-environment jsdom
/**
 * A choose-one request (Hermes clarify, Pi's select: every option `allow_once`, none refusing) reaches the composer as a
 * question, so its options keep the provider's names; an approval or a plan review keeps the localized allow/reject labels
 * unless two of its options share a kind (a label must name exactly one option). The class comes from the runtime's own
 * `permissionWaitKind`, not a renderer copy of it.
 */
import { autorun, observable, runInAction } from 'mobx';
import { describe, expect, it, vi } from 'vitest';
import { host, installAcpChatStoreHost } from './acp-chat-store.test-host';

vi.mock('@renderer/lib/acp/runtime-client', () => ({
  getAcpRuntimeClient: async () => ({}),
}));

installAcpChatStoreHost();
const { AcpChatStore } = await import('./acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');
const { toComposerPermission } = await import('./composer-permission');

describe('permission queue wait kinds', () => {
  it('reads a choose-one request as a question and an allow/reject request as an approval', () => {
    const store = new AcpChatStore('conv-wait-kind', 'proj-1');
    const option = (optionId: string, name: string, kind: string) => ({ optionId, name, kind });
    store.session = {
      sessionState: {
        current: () => ({
          lifecycle: 'working',
          activeTurnId: 'turn-1',
          queuedPrompts: [],
          pendingPermissions: [
            { requestId: 'clarify', toolCall: { title: 'Which colour?' }, options: [option('0', 'red', 'allow_once'), option('1', 'blue', 'allow_once')] },
            { requestId: 'terminal', toolCall: { title: 'rm -rf x' }, options: [option('once', 'Allow once', 'allow_once'), option('deny', 'Deny', 'reject_once')] },
          ],
        }),
      },
    } as never;
    expect(store.permissionQueue.map((item) => [item.requestId, item.waitKind])).toEqual([
      ['clarify', 'question'],
      ['terminal', 'approval'],
    ]);
  });
});

describe('permission band title', () => {
  it('names an MCP call as server · tool (toolCallLabel) — the tool a catalog_call runs, not catalog_call', () => {
    const store = new AcpChatStore('conv-band-title', 'proj-1');
    const toolCall = {
      kind: 'mcp-tool-call',
      title: 'mcp__plugin_gugu-product_gugu__catalog_call',
      server: 'gugu',
      tool: 'catalog_call',
      rawInput: JSON.stringify({ tool: 'dice__roll', args: {} }),
    };
    store.session = {
      sessionState: {
        current: () => ({ pendingPermissions: [{ requestId: 'r1', toolCall, options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }] }] }),
      },
    } as never;
    expect(store.permissionQueue[0]?.title).toBe('gugu, dice__roll');
  });
});

describe('permission band labels', () => {
  const translate = (key: string) => `t:${key}`;
  const labels = (waitKind: 'question' | 'approval' | 'plan', options: Array<[string, string]>) =>
    toComposerPermission(
      { requestId: 'r', toolCallId: 'tc', title: 't', waitKind, options: options.map(([name, kind], i) => ({ optionId: String(i), name, kind })) },
      translate as never,
    )!.options.map((option) => option.label ?? option.name);

  it('a question shows the provider names', () => {
    expect(labels('question', [['red', 'allow_once'], ['blue', 'allow_once']])).toEqual(['red', 'blue']);
  });

  it('an approval keeps localized labels unless two options share a kind', () => {
    expect(labels('approval', [['Allow once', 'allow_once'], ['Allow for this session', 'allow_always'], ['Always allow', 'allow_always'], ['Deny', 'reject_once']]))
      .toEqual(['t:composer.allowOnce', 'Allow for this session', 'Always allow', 't:composer.rejectOnce']);
    expect(labels('approval', [['Yes', 'allow_once'], ['Always', 'allow_always'], ['No', 'reject_once']]))
      .toEqual(['t:composer.allowOnce', 't:composer.allowAlways', 't:composer.rejectOnce']);
  });

  // Claude's adapter keeps an allow-always answer as a project rule (.claude/settings.local.json), not for the session.
  it("Claude's allow-always says it is saved to the project", () => {
    const request = { requestId: 'r', toolCallId: 'tc', title: 't', waitKind: 'approval' as const,
      options: [['Yes', 'allow_once'], ["Yes, and don't ask again for git status", 'allow_always'], ['No', 'reject_once']]
        .map(([name, kind], i) => ({ optionId: String(i), name: name!, kind: kind! })) };
    const label = (harness: string) => toComposerPermission(request as never, translate as never, undefined, harness)!.options[1]!.label;
    expect(label('claude')).toBe('t:composer.allowAlwaysProject');
    expect(label('codex')).toBe('t:composer.allowAlways');
  });

  // A computer that has not updated sends no `about`, and leaves out a detail that only repeats the title.
  it.each([
    { from: 'a Claude command', tool: 'Bash', title: 'git push', kind: 'execute', heading: 't:composer.approvalRunCommand' },
    { from: 'a Codex command', tool: 'git push', title: 'git push', kind: 'execute', heading: 't:composer.approvalRunCommand' },
    { from: 'a file change', tool: 'Edit', title: 'Edit notes.md', kind: 'edit', heading: 't:composer.approvalApplyChanges' },
    { from: 'a named tool', tool: 'dice', title: 'roll two dice', kind: 'other', heading: 't:composer.approvalAllowTool' },
  ])('heads $from from an older computer by what it is, and shows what it would do', ({ tool, title, kind, heading }) => {
    const card = toComposerPermission(
      { requestId: 'r', toolCallId: 'tc', waitKind: 'approval', title, tool, subject: { type: 'tool_call', toolCall: { kind } }, options: [] },
      translate as never,
    )!;
    expect({ title: card.title, detail: card.detail }).toEqual({ title: heading, detail: title });
  });

  // Claude ACP's plan review (claude-agent-acp 1.3.0 permissions/options/tools.js): three allow_always options. Read as a
  // plan they once all became "Always allow" — three buttons nobody can tell apart (mac1 desktop, 10-12).
  it('a plan review keeps the names of options that share a kind', () => {
    expect(labels('plan', [
      ['Yes, manually approve edits', 'allow_once'],
      ['Yes, clear context (1% used) and use auto mode', 'allow_always'],
      ['Yes, and use auto mode', 'allow_always'],
      ['Yes, and bypass permissions', 'allow_always'],
      ['No, keep planning', 'reject_once'],
    ])).toEqual([
      't:composer.allowOnce',
      'Yes, clear context (1% used) and use auto mode',
      'Yes, and use auto mode',
      'Yes, and bypass permissions',
      't:composer.rejectOnce',
    ]);
  });
});

// The plan card answers the same request in the transcript (#7139). The band steps aside only once that card is there: a
// request that lands before its tool row would otherwise leave nothing to answer it with. The session's live models are mobx
// stores (session-wire's createImmutableMobxStore) and the composer is a mobx observer — an autorun stands in for it.
describe('plan review band', () => {
  it('stays while the request is ahead of its tool row, and goes the moment the row lands', async () => {
    const store = new AcpChatStore('conv-plan-band', 'proj-1');
    const toolCall = { kind: 'unknown-tool-call', id: 't1:tool:toolu_1', toolCallId: 'toolu_1', toolName: 'ExitPlanMode', title: 'Approve Plan', status: 'running' };
    const options = [{ optionId: 'exit-plan-default', name: 'Yes', kind: 'allow_once' }, { optionId: 'reject', name: 'No', kind: 'reject_once' }];
    const sessionState = observable.box<{ pendingPermissions: unknown[] }>({ pendingPermissions: [] }, { deep: false });
    const runtime = { lifecycle: 'working' as const, activeTurnId: 't1', generating: true, backgroundCommandTaskIds: [], backgroundAgentCount: 0 };
    // The running turn reaches the page on its timeline, named by the runtime's reading.
    host.show([{ id: 't1', seq: 1, initiator: 'user', items: [] }], runtime);
    const opening = store as unknown as { _historyGeneration: number; _openHistory(generation: number): Promise<void> };
    await opening._openHistory(opening._historyGeneration);
    store.session = { sessionState: { current: () => sessionState.get() } } as never;
    let band: string | null = null;
    const stop = autorun(() => {
      band = toComposerPermission(store.permissionQueue[0], (key) => key, (id) => store.hasActiveToolCall(id))?.requestId ?? null;
    });
    runInAction(() => sessionState.set({ pendingPermissions: [{ requestId: 'plan', toolCall, options }] }));
    expect(store.permissionQueue[0]?.waitKind).toBe('plan');
    expect(band).toBe('plan');
    // The row lands in the running turn on the timeline.
    host.show([{ id: 't1', seq: 1, initiator: 'user', items: [toolCall] } as never], runtime);
    expect(band, 'the card is in the turn: the band must go without waiting for another change').toBeNull();
    stop();
    (store as unknown as { session: unknown }).session = null;
    store.dispose();
  });
});
