/**
 * A picture in a message's words (`![](https://…)`, owner 12-02 msg:993d9aef 「高度不跳动是关键」): its box is decided when
 * it mounts and keeps its size while the picture arrives, and when it cannot be read (the unavailable card in the same
 * box). Once decoded on this device, the next mount lays it out at its own size from the first frame.
 * Real Markdown + real layout; the bytes come from a stand-in read of the web-picture replica (the main process fetch is not here).
 */
import { createNode, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/styles/tokens.css';
import { until } from '../../../../../../../tests/support/awaitCondition';

const fetched = vi.hoisted(() => ({ pending: new Map<string, { resolve: (blob: Blob) => void; reject: (error: Error) => void }>() }));
vi.mock('@/lib/files/webImage', async () => {
  const { replica } = await import('@/lib/replica');
  return {
    webPicture: replica({
      name: 'web-picture',
      scope: 'device',
      read: (_device: string, url: string) => new Promise<Blob>((resolve, reject) => { fetched.pending.set(url, { resolve, reject }) }),
      fresh: Infinity,
    }),
  };
});

const { Markdown } = await import('@/components/markdown/Markdown');
const { knownPictureSize, resetPictureSizesForTest } = await import('@/lib/files/pictureSizes');
const { webPictureKey } = await import('@/components/markdown/pictureBox');

const WIDE = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="500"><rect width="1000" height="500" fill="#888"/></svg>'], { type: 'image/svg+xml' });

let harness: ReturnType<typeof createReactHarness>;
beforeAll(async () => {
  await i18n.changeLanguage('zh-CN');
  localStorage.clear();
  resetPictureSizesForTest();
});
afterEach(() => harness?.cleanup());

async function renderPicture(url: string) {
  harness = createReactHarness();
  harness.container.style.width = '480px';
  await renderWithAppProviders(harness, createNode(Markdown, { trust: 'chat', content: `看图：\n\n![图](${url})\n\n图下面的字` }));
  await until('the picture is asked for', () => fetched.pending.has(url));
  const picture = () => harness.container.querySelector<HTMLElement>('.gg-md-picture')!;
  const after = () => [...harness.container.querySelectorAll('p')].find((p) => p.textContent === '图下面的字')!;
  return { picture, after, rect: () => ({ box: picture().getBoundingClientRect().height, below: after().getBoundingClientRect().top }) }
}

describe('a picture in a message keeps its box', () => {
  it('first time on this device: the waiting box, the same while the picture arrives', async () => {
    const url = 'https://pics.example.org/wide.png';
    const shown = await renderPicture(url);
    const before = shown.rect();
    expect(before.box).toBe(150);
    fetched.pending.get(url)!.resolve(WIDE);
    // Drawn and its size remembered (the picture's onLoad): the next test's mount reads that size. naturalWidth is known
    // before onLoad runs, so waiting for it alone lets the next test start before the size is stored.
    await until('the picture is drawn and its size remembered', () => shown.picture().dataset.picture === 'ready' && knownPictureSize(webPictureKey(url)) !== undefined);
    expect(shown.rect()).toEqual(before);
  });

  it('decoded here before: its own size from the first frame', async () => {
    const shown = await renderPicture('https://pics.example.org/wide.png');
    const { width, height } = shown.picture().getBoundingClientRect();
    expect(width / height).toBeCloseTo(2, 1);
    expect(width).toBeLessThanOrEqual(280);
  });

  it('cannot be read: the unavailable card in the same box', async () => {
    const url = 'https://pics.example.org/gone.png';
    const shown = await renderPicture(url);
    const before = shown.rect();
    fetched.pending.get(url)!.reject(new Error('404'));
    await until('the card is drawn', () => shown.picture().dataset.picture === 'failed');
    expect(shown.rect()).toEqual(before);
    expect(shown.picture().textContent).toContain(i18n.t('messaging:attachmentView.imageUnavailable'));
  });

  it('a private address stays its text: nothing is asked for', async () => {
    harness = createReactHarness();
    await renderWithAppProviders(harness, createNode(Markdown, { trust: 'chat', content: '![lan](http://192.168.1.2/p.png)' }));
    await until('rendered', () => harness.container.textContent?.includes('![lan](http://192.168.1.2/p.png)') === true);
    expect(fetched.pending.has('http://192.168.1.2/p.png')).toBe(false);
    expect(harness.container.querySelector('.gg-md-picture')).toBeNull();
  });
});
