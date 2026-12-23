/** @jsxImportSource solid-js */
import { afterEach, describe, expect, it } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import type { TranscriptTurn } from '@session-chat/model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';
import fixture from './fixtures/nonempty-process-967.json';
import { plainMessageBody } from './fixtures/plain-message-body';

// Only the reported native round: private text, identities and destinations were
// replaced. Its event order, clocks, tool kinds and successful sends are retained.
const recorded = fixture as TranscriptTurn[];
// The incoming message was sent before the recorded MCP call began, so the call is listed under it, on one line with
// the first send that followed; that line is inside the folded agent activity.
const processId = `${recorded[0].id}:process@${recorded[0].items[2].id}`;
const disposers: (() => void)[] = [];
afterEach(() => disposers.splice(0).forEach(dispose => dispose()));

function mount() {
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 72, agentConversation: true });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;width:900px;height:1200px';
  document.body.append(host);
  const view = createChatView({ context, state, parent: host, commands: { onMessageBodyMount: plainMessageBody } });
  disposers.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const header = () => host.querySelector<HTMLButtonElement>(`[data-conversation-process="${processId}"]`)!;
  const steps = () => host.querySelector<HTMLElement>(`[data-process-id="${processId}:steps"]`);
  const settle = () => untilStable('process layout settles', () => [host.querySelector('[data-chat-canvas] [data-chat-rows]')?.childElementCount, host.querySelector<HTMLElement>('[data-chat-canvas]')?.offsetHeight]);
  // A later turn folds the agent activity again; a test opens it after each append.
  const append = (seq: number) => state.transcript.history.append([{
    id: `later-${seq}`, seq, initiator: 'user', outcome: { kind: 'done' }, items: [
      { kind: 'message', id: `later-input-${seq}`, seq: 0, role: 'user', text: 'Another update.' },
      { kind: 'message', id: `later-output-${seq}`, seq: 1, role: 'assistant', text: 'Acknowledged.' },
    ],
  }]);
  const openActivity = async () => {
    await until('confirmed agent sends default folded', () => !!host.querySelector('[data-agent-activity]'));
    for (const button of host.querySelectorAll<HTMLButtonElement>('[data-agent-activity][data-expanded="false"] button[data-collapse-id]')) button.click();
  };
  state.transcript.history.seed(recorded);
  return { host, state, view, header, steps, settle, append, openActivity };
}

describe('historical process disclosure after new turns', () => {
  it('reveals the recorded process when a later reply has already been appended', async () => {
    const v = mount();
    await v.openActivity();
    await until('original header mounts', () => v.header() !== null);
    v.append(1);
    await v.settle();
    await v.openActivity();
    await v.settle();
    v.header().click();
    await until('old header is expanded', () => v.header().getAttribute('aria-expanded') === 'true');
    await v.settle();
    const incoming = v.host.querySelectorAll('[data-user-card]')[1];
    expect(incoming.textContent).toContain('Incoming status update.');
    expect(incoming.compareDocumentPosition(v.header()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(v.steps()).not.toBeNull();
    const run = v.steps()!.querySelector<HTMLButtonElement>('[data-slot="tool-run"] [data-collapse-id]')!;
    expect(run.textContent).toContain('1 MCP tool');
    expect(v.steps()!.querySelector('[data-slot="tool-call-trigger"]')).toBeNull();
    run.click();
    const trigger = () => v.steps()?.querySelector<HTMLElement>('[data-slot="tool-call-trigger"]');
    await until('the recorded MCP row shows its server and tool', () => trigger()?.textContent?.includes('gugu, message_conversations') === true);
    const tool = trigger()!;
    expect(tool.getAttribute('aria-expanded')).toBe('false');
    tool.click();
    await until('the recorded MCP result is disclosed', () => v.steps()?.querySelector('[data-slot="tool-call-result"]')?.textContent?.includes('Status read successfully.') === true);
    expect(v.steps()!.querySelector('[data-slot="tool-call-request"]')?.textContent).toContain('{}');
    expect(v.steps()!.offsetHeight).toBeGreaterThan(0);
  });

  it('can collapse and reopen an older process across successive appends', async () => {
    const v = mount();
    await v.openActivity();
    await until('original header mounts', () => v.header() !== null);
    v.header().click();
    await until('initial process opens', () => v.steps() !== null);
    v.append(1);
    await v.settle();
    await v.openActivity();
    await v.settle();
    v.header().click();
    await until('old header is collapsed', () => v.header().getAttribute('aria-expanded') === 'false');
    await v.settle();
    expect(v.steps()).toBeNull();
    v.append(2);
    await v.settle();
    await v.openActivity();
    await v.settle();
    v.header().click();
    await v.settle();
    expect(v.steps()).not.toBeNull();
    expect(v.steps()!.textContent).toContain('1 MCP tool');
    expect(v.steps()!.querySelector('[data-slot="tool-call-trigger"]')).toBeNull();
  });

  it('keeps send-only segments non-expandable without losing their step counts or bubbles', async () => {
    const v = mount();
    await v.openActivity();
    await until('send bubbles mount', () => v.host.textContent?.includes('Sent status update.'));
    const sent = [...v.host.querySelectorAll<HTMLButtonElement>('[data-conversation-process]')].filter(button => button.disabled && button.textContent?.includes('1 step'));
    expect(sent).toHaveLength(2);
    for (const button of sent) {
      expect(button.hasAttribute('data-collapse-id')).toBe(false);
      expect(button.hasAttribute('aria-expanded')).toBe(false);
      expect(button.querySelector('span[aria-hidden]')).toBeNull();
    }
    expect(v.host.querySelectorAll('[data-agent-conversation-message][data-side="left"] [data-user-card]')).toHaveLength(4);
  });
});
