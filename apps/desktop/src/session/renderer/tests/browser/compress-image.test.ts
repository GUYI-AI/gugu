/** The one image compressor (phone photos, pasted screenshots): JPEG within 2048×2048 pixels, small images and GIFs as they are. */
import { expect, it } from 'vitest';
import { compressImage, sendsCompressed } from '@/lib/files/compressImage';

async function png(width: number, height: number, name = 'shot.png', alpha = 255) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  // Noise, so the PNG is big the way a camera photo is.
  const image = ctx.createImageData(width, height);
  let seed = 2463534242;
  for (let i = 0; i < image.data.length; i += 1) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    image.data[i] = i % 4 === 3 ? alpha : seed & 255;
  }
  ctx.putImageData(image, 0, 0);
  return new File([await canvas.convertToBlob({ type: 'image/png' })], name, { type: 'image/png' });
}

it('shrinks a big photo to a JPEG of at most 2048×2048 pixels, keeping its shape', async () => {
  const big = await png(4000, 3000);
  const out = await compressImage(big);
  expect(out.type).toBe('image/jpeg');
  expect(out.name).toBe('shot.jpg');
  expect(out.size).toBeLessThan(big.size);
  const bitmap = await createImageBitmap(out);
  expect([bitmap.width, bitmap.height]).toEqual([2365, 1774]);
});

it('keeps every pixel of a tall phone screenshot that is already within the budget', async () => {
  const tall = await png(1080, 2400);
  const out = await compressImage(tall);
  expect(out.type).toBe('image/jpeg');
  const bitmap = await createImageBitmap(out);
  expect([bitmap.width, bitmap.height]).toEqual([1080, 2400]);
});

it('puts transparent pixels on white, not black', async () => {
  const clear = await png(2400, 2400, 'clear.png', 0);
  const out = await compressImage(clear);
  const bitmap = await createImageBitmap(out);
  const canvas = new OffscreenCanvas(1, 1);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, 1, 1);
  expect(Math.min(...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3))).toBeGreaterThan(240);
});

it('keeps a small image and a GIF as they are', async () => {
  const small = await png(64, 64);
  expect(await compressImage(small)).toBe(small);
  const gif = new File([new Uint8Array(600_000)], 'a.gif', { type: 'image/gif' });
  expect(await compressImage(gif)).toBe(gif);
});

it('compresses photos for everyone and pastes only for agents; picked and dropped files go as they are', () => {
  expect(['photo', 'paste', 'drop', 'file', undefined].map(source => sendsCompressed('agent', source as never))).toEqual([true, true, false, false, false]);
  expect(['photo', 'paste', 'drop', 'file', undefined].map(source => sendsCompressed('people', source as never))).toEqual([true, false, false, false, false]);
});
