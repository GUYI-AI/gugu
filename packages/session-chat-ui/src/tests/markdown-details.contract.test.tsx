/** @jsxImportSource solid-js */
import { afterEach, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createChatContext } from '../chat-context';
import { createChatView } from '../chat-view';
import { createChatState } from '../state/chat-state';
import type { TranscriptTurn } from '../model';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

const answer = 'Result\n\n<details><summary>Method</summary>\n\nFirst **step**\n\n<details>\n<summary>Numbers</summary>\n\nTotal: 42\n</details>\n\n</details>\n\nAfter';
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach(cleanup => cleanup()));

function turn(seq: number, text: string, streaming = false): TranscriptTurn {
  return {
    id: 'turn-' + seq, seq, initiator: 'user', ...(!streaming && { outcome: { kind: 'done' as const } }),
    items: [
      { kind: 'message', id: 'q' + seq, seq: 0, role: 'user', text: 'Show the result.' },
      { kind: 'message', id: 'a' + seq, seq: 1, role: 'assistant', text },
    ],
  };
}

function mount() {
  const context = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 72, agentConversation: true } });
  const state = createChatState(context);
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;inset:0;width:800px;height:660px';
  const copy = vi.fn(async (_text: string) => {});
  const view = createChatView({ context, state, parent: host, commands: { writeClipboardText: copy } });
  cleanups.push(() => { view.dispose(); state.dispose(); context.dispose(); host.remove(); });
  const row = (id = 'a0') => host.querySelector<HTMLElement>('[data-agent-conversation-message="' + id + '"]');
  const fold = (i = 0) => row()?.querySelectorAll('details')[i];
  const settle = () => untilStable('measured reply', () => [row()?.offsetHeight, row('q1')?.getBoundingClientRect().top]);
  return { state, view, row, fold, settle, copy };
}

it('measures native disclosures, preserves the next row and remembers nested choices after virtualization', async () => {
  const { state, view, row, fold, settle, copy } = mount();
  state.transcript.history.seed(Array.from({ length: 80 }, (_, i) => turn(i, i < 2 ? answer : 'Following answer')));
  view.scrollToTop();
  await until('the first two replies', () => !!fold() && !!row('q1'));
  await settle();
  const gap = () => row('q1')!.getBoundingClientRect().top - row()!.getBoundingClientRect().bottom;
  const before = gap();
  const collapsed = row()!.offsetHeight;
  expect(row()!.innerText).toContain('Method');
  expect(row()!.innerText).not.toContain('First step');
  expect(row()!.innerText).toContain('After');
  const summary = fold()!.querySelector('summary')!;
  summary.focus();
  await userEvent.keyboard('{Enter}');
  await until('the card grows', () => row()!.offsetHeight > collapsed);
  await settle();
  expect(document.activeElement).toBe(summary);
  expect(row()!.innerText).toContain('First step');
  expect(row()!.innerText).not.toContain('Total: 42');
  fold(1)!.querySelector('summary')!.click();
  await until('the inner block opens', () => row()!.innerText.includes('Total: 42'));
  await settle();
  expect(gap()).toBeGreaterThanOrEqual(0);
  expect(Math.abs(gap() - before)).toBeLessThanOrEqual(1);
  const body = row()!.querySelector<HTMLElement>('.gg-md')!;
  expect(body.closest('[data-block-id]')!.clientHeight).toBe(body.offsetHeight);
  expect(row('a1')?.querySelector('details')?.open).toBe(false);
  view.scrollToBottom();
  await until('first reply was unmounted', () => !!row('a79') && !row());
  view.scrollToTop();
  await until('first reply remounted', () => !!row() && !!row('q1'));
  await settle();
  expect(fold()?.open).toBe(true);
  expect(fold(1)?.open).toBe(true);
  expect(Math.abs(gap() - before)).toBeLessThanOrEqual(1);
  fold()!.querySelector('summary')!.focus();
  await userEvent.keyboard(' ');
  await until('the card shrinks', () => row()!.offsetHeight === collapsed);
  row()!.querySelector<HTMLButtonElement>('[data-slot="message-copy"]')!.click();
  expect(copy).toHaveBeenCalledWith(answer);
});

it('keeps an unfinished reply readable and an opened fold open through streaming and settlement', async () => {
  const { state, row, fold, settle } = mount();
  const write = (text: string) => state.transcript.activeTurn.set(turn(0, text, true), 'generating');
  write('Result\n\n');
  write(answer.split('</details>')[0]! + '\n\nMore to come');
  await until('incomplete body visible', () => !!row()?.innerText.includes('More to come'));
  expect(fold()).toBeUndefined();
  write(answer);
  await until('paired', () => !!fold());
  expect(fold()!.open).toBe(false);
  fold()!.querySelector('summary')!.click();
  await until('expanded', () => !!fold()?.open);
  await settle();
  const appended = answer + ' the update';
  write(appended);
  await until('updated', () => !!row()?.innerText.includes('After the update'));
  expect(fold()?.open).toBe(true);
  state.transcript.activeTurn.set(null);
  state.transcript.history.seed([turn(0, appended)]);
  await settle();
  expect(fold()?.open).toBe(true);
  expect(row()!.innerText).toContain('First step');
});

it('copies a fenced example literally and keeps a separate adjacent disclosure closed', async () => {
  const { state, row, fold, copy, settle } = mount();
  const example = '<details><summary>Example</summary>Body</details>';
  state.transcript.history.seed([turn(0, '<details><summary>Example</summary>\n~~~html\n' + example +
    '\n~~~\n</details>\n' + example)]);
  await until('both disclosures', () => !!fold(1));
  expect(fold(2)).toBeUndefined();
  await userEvent.click(fold()!.querySelector('summary')!);
  await settle();
  expect(fold(1)?.open).toBe(false);
  const button = row()!.querySelector<HTMLButtonElement>('details [data-gg-copy]')!;
  button.click();
  expect(copy).toHaveBeenCalledWith(example);
  expect(fold()?.open).toBe(true);
});

it('opens the whole explanation when it makes an older reply exceed its preview', async () => {
  const { state, row, view, fold, settle } = mount();
  const notes = Array.from({ length: 18 }, (_, i) => 'Step ' + i).join('\n');
  state.transcript.history.seed([turn(0, '<details><summary>Steps</summary>\n' + notes + '\n</details>'), turn(1, 'Next')]);
  view.scrollToTop();
  await until('earlier answer', () => !!fold() && !!row('q1'));
  await userEvent.click(fold()!.querySelector('summary')!);
  await until('the explanation opens', () => !!fold()?.open);
  await settle();
  const card = row()!.querySelector<HTMLElement>('[data-user-card]')!;
  expect(card.scrollHeight).toBeLessThanOrEqual(card.clientHeight + 1);
  expect(fold()!.getBoundingClientRect().bottom).toBeLessThanOrEqual(row('q1')!.getBoundingClientRect().top);
});
