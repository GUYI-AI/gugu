/** @jsxImportSource solid-js */
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createChatContext } from '@session-chat/chat-context';
import { createChatView } from '@session-chat/chat-view';
import { createChatState } from '@session-chat/state/chat-state';
import type { TranscriptItem, TranscriptTurn } from '@session-chat/model';
import { conversationStepData, conversationStepUnitDef } from '@session-chat/components/rows/conversation-step/conversation-step.def';
import { defaultChatTranslator } from '@session-chat/localization';
import { makeContractCtx, renderAndMeasureUnit } from './contract';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const disposers: (() => void)[] = [];
afterEach(() => { getSelection()?.removeAllRanges(); disposers.splice(0).forEach(dispose => dispose()); });
const command = (id: string, seq: number, text = `echo ${id}`): TranscriptItem => ({
  kind: 'execute-tool-call', id, seq, toolCallId: id, command: text, title: text, status: 'done',
});
function mount(items: TranscriptItem[], width: number, agentConversation = true) {
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 72, agentConversation });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0;width:${width}px;height:5000px`;
  document.body.append(host);
  const view = createChatView({ context, state, parent: host });
  disposers.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const turn: TranscriptTurn = { id: 'once', seq: 0, initiator: 'user', startedAt: 1000, endedAt: 9000,
    outcome: { kind: 'done' }, items: [
      { kind: 'message', id: 'input', seq: 0, role: 'user', text: 'Show the steps.' },
      ...items,
      { kind: 'message', id: 'answer', seq: 99, role: 'assistant', text: 'Fixture complete.' },
    ] };
  state.transcript.history.seed([turn]);
  state.viewState.setCollapsed('once:process', true);
  return { host, state, settle: () => untilStable('expanded rows settle', () => host.querySelector('[data-chat-canvas]')?.getBoundingClientRect().height) };
}
function textNode(root: HTMLElement, marker: string): Text {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walk.nextNode())) if (node.textContent?.includes(marker)) return node as Text;
  throw new Error(`Missing rendered text: ${marker}`);
}
function select(root: HTMLElement, marker: string) {
  const node = textNode(root, marker);
  const start = node.textContent!.indexOf(marker);
  getSelection()!.setBaseAndExtent(node, start, node, start + marker.length);
  node.parentElement!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  expect(getSelection()!.toString()).toBe(marker);
}

// Shared transcript renderer: narrow phone column and wide desktop column.
describe.each([390, 900])('expanded text appears once at width %s', width => {
  it('replaces narration preview in place, toggles by keyboard and preserves selection and following geometry', async () => {
    const marker = 'NARRATION-ONCE';
    const text = `${marker}: ${'An intermediate explanation with enough detail to wrap. '.repeat(18)}Narration ending.`;
    const v = mount([{ kind: 'message', id: 'narration', seq: 1, role: 'assistant', text }, command('after', 2)], width);
    const row = () => v.host.querySelector<HTMLElement>('[data-conversation-narration="narration"]')!;
    const toggle = () => row().querySelector<HTMLElement>('[aria-expanded]')!;
    const next = () => v.host.querySelector<HTMLElement>('[data-slot="tool-run"]')!;
    await until('collapsed narration and following step mount', () => !!row() && !!next());
    await v.settle();
    expect(row().offsetHeight).toBe(46);
    expect(row().textContent).toContain('…');
    const collapsedDistance = next().getBoundingClientRect().top - row().getBoundingClientRect().top;
    toggle().focus();
    await userEvent.keyboard('{Enter}');
    await until('narration expands with aria state', () => toggle().getAttribute('aria-expanded') === 'true');
    await v.settle();
    expect(row().textContent!.split(marker)).toHaveLength(2);
    expect(row().textContent).toContain('Narration ending.');
    expect(row().textContent).not.toContain('…');
    const range = document.createRange();
    range.selectNodeContents(textNode(row(), marker));
    expect(range.getClientRects()[0].top - row().getBoundingClientRect().top).toBeLessThan(20);
    const tail = document.createRange();
    tail.selectNodeContents(textNode(row(), 'Narration ending.'));
    const bottomGap = row().getBoundingClientRect().bottom - [...tail.getClientRects()].at(-1)!.bottom;
    expect(bottomGap).toBeGreaterThanOrEqual(0);
    expect(bottomGap).toBeLessThanOrEqual(12);
    const grown = row().offsetHeight - 46;
    expect(Math.abs(next().getBoundingClientRect().top - row().getBoundingClientRect().top - collapsedDistance - grown)).toBeLessThanOrEqual(1);
    select(row(), marker);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    getSelection()!.removeAllRanges();
    toggle().focus();
    await userEvent.keyboard(' ');
    await until('narration collapses with aria state', () => toggle().getAttribute('aria-expanded') === 'false');
    await v.settle();
    expect(row().offsetHeight).toBe(46);
    expect(Math.abs(next().getBoundingClientRect().top - row().getBoundingClientRect().top - collapsedDistance)).toBeLessThanOrEqual(1);
  });

  it('keeps its line and writes the whole command in the box under it', async () => {
    const marker = 'COMMAND-ONCE';
    const text = `echo ${marker} ${'long-command-argument '.repeat(24)}`;
    const source = command('command', 1, text);
    const v = mount([source], width);
    await until('tool run mounts', () => !!v.host.querySelector('[data-slot="tool-run"] [data-collapse-id]'));
    v.host.querySelector<HTMLElement>('[data-slot="tool-run"] [data-collapse-id]')!.click();
    const row = () => v.host.querySelector<HTMLElement>('[data-conversation-step="command"]')!;
    await until('tool step mounts', () => !!row());
    const toggle = row().querySelector<HTMLButtonElement>('button')!;
    const before = [...toggle.querySelectorAll('span')].map(span => span.textContent).filter(Boolean);
    expect(toggle.querySelector('code')?.textContent).toBe(text.trim());
    toggle.focus();
    await userEvent.keyboard('{Enter}');
    await until('tool detail opens', () => toggle.getAttribute('aria-expanded') === 'true');
    await v.settle();
    // Once on the line, which does not move, and once whole in the box.
    expect(row().textContent!.split(marker)).toHaveLength(3);
    expect(toggle.querySelector('code')?.textContent).toBe(text.trim());
    for (const label of before) expect(toggle.textContent).toContain(label);
    select(row().querySelector<HTMLElement>('[data-slot="tool-call-request"]')!, marker);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    getSelection()!.removeAllRanges();
    toggle.focus();
    await userEvent.keyboard(' ');
    await until('tool detail closes', () => toggle.getAttribute('aria-expanded') === 'false');
    expect(row().textContent!.split(marker)).toHaveLength(2);
  });

  it('keeps code literal inside the collapsed first line while removing surrounding emphasis', async () => {
    const text = '**Check `__init__`** and `x**2 + y**2` *here*\n\nDetails below.';
    const v = mount([{ kind: 'thinking', id: 'code', seq: 1, segmentId: 'code', status: 'done', startedAt: 1000, text }], width, false);
    const toggle = () => v.host.querySelector<HTMLElement>('[data-collapse-id="code"]')!;
    await until('code summary mounts', () => !!toggle());
    expect(toggle().textContent).toContain('Check __init__ and x**2 + y**2 here');
    toggle().click();
    await until('code expands', () => toggle().getAttribute('aria-expanded') === 'true');
    expect(v.host.textContent).toContain('__init__');
    expect(v.host.textContent).toContain('x**2 + y**2');
  });

  it('drops the thinking summary when its full reasoning is expanded', async () => {
    const marker = 'THINKING-ONCE';
    const v = mount([{ kind: 'thinking', id: 'thought', seq: 1, segmentId: 'thought', status: 'done', startedAt: 1000,
      text: `${marker}\n\n${'Reasoning detail. '.repeat(30)}` }], width, false);
    const toggle = () => v.host.querySelector<HTMLElement>('[data-collapse-id="thought"]')!;
    await until('thinking disclosure mounts', () => !!toggle());
    expect(toggle().textContent).toContain(marker);
    toggle().click();
    await until('thinking expands', () => toggle().getAttribute('aria-expanded') === 'true');
    expect(toggle().textContent).not.toContain(marker);
    expect(v.host.textContent!.split(marker)).toHaveLength(2);
    toggle().focus();
    await userEvent.keyboard(' ');
    await until('thinking collapses by keyboard', () => toggle().getAttribute('aria-expanded') === 'false');
    expect(toggle().textContent).toContain(marker);
  });
});


it.each([390, 900])('keeps an expanded background action/status and measures its painted height at %s', async width => {
  const source = { kind: 'execute-tool-call' as const, id: 'background', toolCallId: 'background', seq: 1,
    command: 'echo ' + 'long-background-argument '.repeat(30), title: 'background fixture', status: 'done' as const,
    backgroundTaskId: 'task' };
  const data = conversationStepData(source, defaultChatTranslator);
  const reading = await renderAndMeasureUnit(conversationStepUnitDef, data,
    makeContractCtx({ width, isCollapsed: () => true }), host => {
      const button = host.querySelector('button')!;
      expect(button.textContent).toContain(data.actionLabel);
      expect(button.textContent).toContain(data.stateLabel);
      expect(button.querySelector('code')?.textContent).toBe(source.command.trim());
      return {};
    });
  expect(reading.dom).toBe(reading.computed);
});


it('keeps a now-unclipped tool detail visible with a saved expanded flag', async () => {
  const source = { kind: 'execute-tool-call' as const, id: 'short', toolCallId: 'short', seq: 1,
    command: 'echo short', title: 'echo short', status: 'done' as const };
  const data = conversationStepData(source, defaultChatTranslator);
  const reading = await renderAndMeasureUnit(conversationStepUnitDef, data,
    makeContractCtx({ width: 900, isCollapsed: () => true }), host => {
      expect(host.querySelector('code')?.textContent).toBe('echo short');
      expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBeNull();
      return {};
    });
  expect(reading.dom).toBe(26);
  expect(reading.computed).toBe(26);
});
