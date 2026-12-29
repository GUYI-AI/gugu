/** @jsxImportSource solid-js */
import { CachesContext } from '@session-chat/components/contexts/CachesContext';
import { CommandsContext } from '@session-chat/components/contexts/CommandsContext';
import { ThemeContext } from '@session-chat/components/contexts/ThemeContext';
import { measureBlockCached } from '@session-chat/components/rows/markdown/block-stack';
import { htmlBlockDef } from '@session-chat/components/rows/markdown/html/html.def';
import type { HtmlBlock } from '@session-chat/core/markdown/document';
import { parseMarkdownToBlocks } from '@session-chat/core/markdown/parse';
import { makeContractCtx } from '@session-chat/tests/contract';
import { createSignal, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, expect, it } from 'vitest';
import { until } from '../../../../tests/support/awaitCondition';

let dispose: (() => void) | undefined;
let root: HTMLDivElement | undefined;
afterEach(() => { dispose?.(); root?.remove(); });

const png = (width: number, height: number) => new Promise<Blob | null>((resolve) => {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  canvas.getContext('2d')!.fillRect(0, 0, width, height);
  canvas.toBlob(resolve);
});

it.each([
  ['a small picture', '![icon](/work/icon.png)', 1, 48],
  ['a tall picture', '![page](/work/tall.png)', 1, 320],
  ['two pictures too wide for one line', '![a](/work/wide.png) ![b](/work/wide.png)', 2, undefined],
  ['a file that is gone', '![old](/work/gone.png)', 0, undefined],
])('takes the height it is drawn at, not the one held for it: %s', async (_name, source, drawn, height) => {
  const block = parseMarkdownToBlocks('t', source)[0] as HtmlBlock;
  expect(block.figure?.kind).toBe('pictures');
  const ctx = makeContractCtx({ width: 280 });
  const held = measureBlockCached(block, ctx);
  root = document.createElement('div');
  root.style.cssText = 'position:relative;width:280px';
  document.body.append(root);
  const Render = htmlBlockDef.Render;
  const readOutputImage = async (output: { path?: string }) => /icon/.test(output.path!) ? png(48, 48) : /tall/.test(output.path!) ? png(600, 1500) : /wide/.test(output.path!) ? png(1600, 880) : null;
  dispose = render(() => (
    <ThemeContext.Provider value={() => ctx.theme}>
      <CachesContext.Provider value={ctx.caches}>
        <CommandsContext.Provider value={() => ({ readOutputImage }) as never}>
          <Render node={held as never} />
        </CommandsContext.Provider>
      </CachesContext.Provider>
    </ThemeContext.Provider>
  ), root);
  const row = () => root!.querySelector<HTMLElement>('.gg-md-pictures')!;
  await until('every picture has settled', () => row().hasAttribute('data-settled'));
  const painted = Math.ceil(row().getBoundingClientRect().height);
  expect(row().querySelectorAll('img')).toHaveLength(drawn);
  if (height) expect(painted).toBe(height);
  expect(row().scrollHeight).toBeLessThanOrEqual(painted);
  expect(measureBlockCached(block, ctx).height).toBe(painted);
});

it.each([
  ['a small picture', '![icon](/work/icon.png)'],
  ['two pictures that wrap when the column narrows', '![a](/work/wide.png) ![b](/work/wide.png)'],
])('reports its height again when the column changes width: %s', async (_name, source) => {
  const block = parseMarkdownToBlocks('t', source)[0] as HtmlBlock;
  const ctx = makeContractCtx({ width: 600 });
  const at = (width: number) => measureBlockCached(block, { ...ctx, width });
  const [node, setNode] = createSignal(at(600));
  root = document.createElement('div');
  root.style.cssText = 'position:relative;width:600px';
  document.body.append(root);
  const Render = htmlBlockDef.Render;
  const readOutputImage = async (output: { path?: string }) => /icon/.test(output.path!) ? png(48, 48) : png(1600, 880);
  dispose = render(() => (
    <ThemeContext.Provider value={() => ctx.theme}>
      <CachesContext.Provider value={ctx.caches}>
        <CommandsContext.Provider value={() => ({ readOutputImage }) as never}>
          <Render node={node() as never} />
        </CommandsContext.Provider>
      </CachesContext.Provider>
    </ThemeContext.Provider>
  ), root);
  const row = () => root!.querySelector<HTMLElement>('.gg-md-pictures')!;
  const painted = () => Math.ceil(row().getBoundingClientRect().height);
  await until('every picture has settled', () => row().hasAttribute('data-settled'));
  for (const width of [280, 600, 360]) {
    root.style.width = `${width}px`;
    setNode(at(width));
    await until(`the height at ${width}px is the one drawn`, () => at(width).height === painted());
  }
});

it('keeps the drawn pictures when the row is built again, and reads them afresh once they have gone', async () => {
  const block = parseMarkdownToBlocks('t', '![a](/work/a.png) ![gone](/work/gone.png)')[0] as HtmlBlock;
  const ctx = makeContractCtx({ width: 280 });
  const held = measureBlockCached(block, ctx);
  root = document.createElement('div');
  root.style.cssText = 'position:relative;width:280px';
  document.body.append(root);
  const Render = htmlBlockDef.Render;
  let reads = 0;
  const readOutputImage = async (output: { path?: string }) => (reads += 1, /gone/.test(output.path!) ? null : png(48, 48));
  const [shown, setShown] = createSignal(1);
  dispose = render(() => (
    <ThemeContext.Provider value={() => ctx.theme}>
      <CachesContext.Provider value={ctx.caches}>
        <CommandsContext.Provider value={() => ({ readOutputImage }) as never}>
          <Show when={shown()} keyed>{(_build) => <Render node={held as never} />}</Show>
        </CommandsContext.Provider>
      </CachesContext.Provider>
    </ThemeContext.Provider>
  ), root);
  const row = () => root!.querySelector<HTMLElement>('.gg-md-pictures[data-settled]');
  await until('the pictures have settled', () => !!row());
  const before = row()!;
  const image = before.querySelector('img');
  setShown(2);
  await Promise.resolve();
  expect(row()).not.toBe(before);
  expect(row()!.querySelector('img')).toBe(image);
  expect(row()!.querySelectorAll('[data-failed]')).toHaveLength(1);
  expect(reads).toBe(2);
  setShown(0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  setShown(3);
  await until('they are read again', () => !!row());
  expect(reads).toBe(4);
  expect(row()!.querySelector('img')!.naturalWidth).toBe(48);
});

it('keeps a message\'s picture height when a later message shows the same file at another size', async () => {
  const ctx = makeContractCtx({ width: 280 });
  const [first, later] = ['first', 'later'].map((message) => parseMarkdownToBlocks(message, '![a](/work/a.png)')[0] as HtmlBlock);
  root = document.createElement('div');
  root.style.cssText = 'position:relative;width:280px';
  document.body.append(root);
  const Render = htmlBlockDef.Render;
  let size = 48;
  const readOutputImage = async () => png(size, size);
  const [both, setBoth] = createSignal(false);
  const draw = (block: HtmlBlock) => <Render node={measureBlockCached(block, ctx) as never} />;
  dispose = render(() => (
    <ThemeContext.Provider value={() => ctx.theme}>
      <CachesContext.Provider value={ctx.caches}>
        <CommandsContext.Provider value={() => ({ readOutputImage }) as never}>
          {draw(first!)}
          <Show when={both()}>{draw(later!)}</Show>
        </CommandsContext.Provider>
      </CachesContext.Provider>
    </ThemeContext.Provider>
  ), root);
  const settled = () => root!.querySelectorAll('.gg-md-pictures[data-settled]');
  await until('the first is drawn', () => settled().length === 1);
  size = 200;
  setBoth(true);
  await until('the later one is drawn', () => settled().length === 2);
  expect(measureBlockCached(first!, ctx).height).toBe(48);
  expect(measureBlockCached(later!, ctx).height).toBe(200);
});

it('names a picture on the web, or inside a sentence, instead of drawing it', () => {
  for (const source of ['![x](https://example.com/x.png)', 'see ![x](/work/x.png) here'])
    expect((parseMarkdownToBlocks('t', source)[0] as HtmlBlock).figure).toBeUndefined();
});
