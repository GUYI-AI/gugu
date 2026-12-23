import { expect, it, vi } from 'vitest';
import { createChatContext } from '@session-chat/chat-context';
import { createChatState } from '@session-chat/state/chat-state';
import { createChatView } from '@session-chat/chat-view';
import type { TranscriptTurn } from '@session-chat/model';
import { textFilePatch } from '@gugu/session-core/lib';
import { until } from '../../../../tests/support/awaitCondition';

const picture = () => new Promise<Blob | null>((resolve) => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 828, height: 468 });
  canvas.getContext('2d')!.fillRect(0, 0, 828, 468);
  canvas.toBlob(resolve);
});
const open = (id: string, target: { path?: string; url?: string }) => ({
  kind: 'mcp-tool-call', id, seq: 0, toolCallId: id, title: 'mcp__gugu__session_open_in_tab', server: 'gugu', tool: 'session_open_in_tab', status: 'done',
  rawInput: JSON.stringify(target), outputText: JSON.stringify({ opened: true, ...target }), parentToolCallId: null,
});
const write = (path: string, before: string | null = null) => ({
  kind: 'patch-tool-call', id: `w${path}`, seq: 0, toolCallId: `w${path}`, title: 'Write', status: 'done', locations: [{ path }], contentBlocks: [textFilePatch(path, before, '<h1>Report</h1>\n')],
});

async function mount(calls: object[], commands: object, check: (host: HTMLElement, cards: HTMLElement[]) => Promise<void>) {
  const context = createChatContext({ locale: () => 'en-US' });
  const state = createChatState(context);
  state.transcript.history.seed([{ id: 't', seq: 1, initiator: 'user', startedAt: 1_000, endedAt: 61_000, outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'u', seq: 0, role: 'user', text: 'Make a report' }, ...calls, { kind: 'message', id: 'reply', seq: 0, role: 'assistant', text: 'The report is ready.' },
  ] } as unknown as TranscriptTurn]);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:0;left:0;width:720px;height:640px';
  document.body.append(host);
  const view = createChatView({ context, state, parent: host, commands: commands as never });
  try {
    const cards = () => [...host.querySelectorAll<HTMLElement>('[data-output-id]')];
    await until('cards mount', () => cards().length, (count) => count > 0);
    await check(host, cards());
  } finally { view.dispose(); host.remove(); }
}
const size = (element: HTMLElement) => [element.offsetWidth, element.offsetHeight];
/** Where the card and each of its parts are. */
const layout = (card: HTMLElement) => [card, ...card.querySelectorAll('[data-slot="output-picture"], strong, small, [data-slot="file-change-mode"]')].map((part) => {
  const { x, y, width, height } = part.getBoundingClientRect();
  return [part.tagName, x, y, width, height];
});

it('draws one finished work large, at the same size before and after its first screen arrives', async () => {
  let arrive!: (blob: Blob | null) => void;
  const onOpenOutput = vi.fn(), onOutputMenu = vi.fn();
  await mount([write('/w/report.html'), open('o', { path: '/w/report.html' })], {
    onOpenOutput, onOutputMenu, outputOpenMode: () => ({ label: 'Open with', menu: true }), readOutputImage: () => new Promise((resolve) => { arrive = resolve; }),
  }, async (host, [card]) => {
    const laid = layout(card!);
    // A page made in this turn is shown once, as the page: no Edited card repeats its name.
    expect(host.querySelector('[data-slot="file-change-summary"]')).toBeNull();
    await until('the first screen is asked for', () => !!arrive);
    expect(size(card!)).toEqual([276, 212]);
    expect(card!.querySelector('img')).toBeNull();
    // Being made: its outline, no icon that would say it is all there is.
    expect(card!.querySelector('[data-slot="output-wait"]')).not.toBeNull();
    expect(card!.querySelector('[data-slot="output-picture"] svg')).toBeNull();
    arrive(await picture());
    await until('the first screen shows', () => card!.querySelector('img')?.naturalWidth, (width) => width === 828);
    expect(layout(card!)).toEqual(laid);
    await until('the outline leaves', () => card!.querySelector('[data-slot="output-wait"]'), (outline) => !outline);
    expect(layout(card!)).toEqual(laid);
    card!.querySelector<HTMLElement>('[data-slot="file-change-mode"]')!.click();
    expect(onOutputMenu).toHaveBeenCalledTimes(1);
    expect(onOpenOutput).not.toHaveBeenCalled();
    const name = card!.querySelector('strong')!.getBoundingClientRect();
    (document.elementFromPoint(name.left + 4, name.top + 4) as HTMLElement).closest('button')!.click();
    expect(onOpenOutput).toHaveBeenCalledTimes(1);
  });
});

it('keeps several in the tile grid, each with its first screen or its icon', async () => {
  const asked: string[] = [];
  await mount([open('a', { path: '/w/a.pptx' }), open('b', { path: '/w/locked.docx' }), open('c', { path: '/w/data.zip' }), open('d', { url: 'https://example.com/' })], {
    onOpenOutput: () => undefined, readOutputImage: async (output: { path?: string }) => { asked.push(output.path!); return output.path === '/w/a.pptx' ? picture() : null; },
  }, async (_host, cards) => {
    await until('the slides show', () => !!cards[0]!.querySelector('img'));
    for (const card of cards) expect(size(card)).toEqual([136, 136]);
    expect(asked.sort()).toEqual(['/w/a.pptx', '/w/locked.docx']);
    expect(cards.slice(1).map((card) => !!card.querySelector('img'))).toEqual([false, false, false]);
    // The one that could not be made, and the one that never had a first screen, rest on their icon.
    for (const card of cards.slice(1)) {
      expect(card.querySelector('[data-slot="output-picture"] svg')).not.toBeNull();
      expect(card.querySelector('[data-slot="output-wait"]')).toBeNull();
    }
  });
});

it('keeps the layout of a picture card while its picture is read, and when it cannot be', async () => {
  const answers = new Map<string, (blob: Blob | null) => void>();
  await mount([open('a', { path: '/w/chart.png' }), open('b', { path: '/w/gone.png' }), open('c', { path: '/w/data.zip' })], {
    onOpenOutput: () => undefined, readOutputImage: (output: { path?: string }) => new Promise((resolve) => { answers.set(output.path!, resolve); }),
  }, async (_host, cards) => {
    await until('both pictures are asked for', () => answers.size, (count) => count === 2);
    const laid = cards.map(layout);
    answers.get('/w/chart.png')!(await picture());
    answers.get('/w/gone.png')!(null);
    await until('the picture shows', () => cards[0]!.querySelector('img')?.naturalWidth, (width) => width === 828);
    expect(cards.map(layout)).toEqual(laid);
    expect(cards.map((card) => card.querySelector('strong')!.textContent)).toEqual(['chart.png', 'gone.png', 'data.zip']);
  });
});

it.each([['alone', 1, [276, 212]], ['among others', 2, [136, 136]]])('keeps the size of a page that cannot be opened here, %s, and says why in full', async (_name, count, box) => {
  const readOutputImage = vi.fn(async () => picture()), reason = 'Opens only on the device';
  await mount([open('o', { url: 'http://localhost:5173/' }), open('p', { path: '/w/data.zip' })].slice(0, count), {
    onOpenOutput: () => undefined, outputUnavailable: (output: { url?: string }) => (output.url ? reason : null), readOutputImage,
  }, async (_host, [card]) => {
    expect(size(card!)).toEqual(box);
    const line = card!.querySelector('small')!;
    expect(line.textContent).toBe(reason);
    expect([line.scrollWidth <= line.clientWidth, line.getBoundingClientRect().bottom <= card!.getBoundingClientRect().bottom]).toEqual([true, true]);
    expect(card!.querySelector('button')!.getAttribute('aria-label')).toBe('localhost:5173');
    expect(readOutputImage).not.toHaveBeenCalled();
  });
});

it.each([['alone', 1], ['among others', 2]])('keeps the name where it is when the menu turns from one action into several, %s', async (_name, count) => {
  let menu = false;
  const commands = { onOpenOutput: () => undefined, onOutputMenu: () => undefined, outputOpenMode: () => (menu ? { label: '打开方式', menu: true } : { label: '复制路径', menu: false }) };
  const outputs = [open('o', { path: '/w/a very long name of a report that does not fit.html' }), open('p', { path: '/w/data.zip' })].slice(0, count);
  const names: unknown[] = [];
  for (menu of [false, true]) await mount(outputs, commands, async (_host, [card]) => { names.push(layout(card!).slice(0, count === 1 ? 4 : 3)); });
  expect(names[1]).toEqual(names[0]);
});

it.each([
  ['the page was there before', [write('/w/report.html', '<h1>Old</h1>\n')], 1],
  ['another file changed too', [write('/w/report.html'), write('/w/build.py')], 2],
])('keeps the whole Edited card when %s', async (_name, writes, files) => {
  await mount([...writes, open('o', { path: '/w/report.html' })], { onOpenOutput: () => undefined, onOpenFileChange: () => undefined, readOutputImage: picture }, async (host, cards) => {
    expect(cards).toHaveLength(1);
    const edited = host.querySelector('[data-slot="file-change-summary"]')!;
    expect(edited.textContent).toContain(files === 1 ? 'report.html' : '2');
  });
});
