import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_ICON_PIXELS, ICON_PIXELS, MAX_ICON_BYTES } from '@shared/extensions/app-icon';
import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import { answerAppIconCall, renderAppIcon } from './app-icon';

const decode = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ nativeImage: { createFromBuffer: decode } }));

const dirs: string[] = [];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'gugu-ext-icon-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  windowOverLink(null);
  Reflect.deleteProperty(process.versions, 'electron');
  decode.mockReset();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// A gugu server is this process without Electron: its nativeImage decodes nothing, so every App on a remote server was
// listed with no icon (the Installed list drew a blank plate). There sharp re-encodes it, as it draws the server's previews.
describe('an App icon outside Electron (the gugu server)', () => {
  it('is re-encoded by sharp at the asked size, and a file that is no image keeps the generic mark', async () => {
    expect(process.versions.electron).toBeUndefined();
    const dir = fixture();
    writeFileSync(join(dir, 'app.png'), await sharp({ create: { width: 3, height: 5, channels: 4, background: '#3366ff' } }).png().toBuffer());
    writeFileSync(join(dir, 'fake.png'), 'not an image');

    const rendered = await renderAppIcon(dir, 'app.png', APP_ICON_PIXELS);
    if (!('dataUrl' in rendered)) throw new Error(rendered.reason);
    expect(rendered.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    const drawn = await sharp(Buffer.from(rendered.dataUrl.split(',')[1]!, 'base64')).metadata();
    expect([drawn.format, drawn.width, drawn.height]).toEqual(['png', APP_ICON_PIXELS, APP_ICON_PIXELS]);

    expect(await renderAppIcon(dir, 'fake.png')).toEqual({ reason: 'icon is not an image the host can decode' });
  });
});

describe('desktop App icons', () => {
  it.each([ICON_PIXELS, APP_ICON_PIXELS])('the account sends only bytes and size, the window draws %d px', async (pixels) => {
    const dir = fixture();
    const bytes = Buffer.from('input');
    writeFileSync(join(dir, 'icon.png'), bytes);
    const resize = vi.fn(() => ({ toPNG: () => Buffer.from('output') }));
    decode.mockReturnValue({ isEmpty: () => false, resize });
    const ask = vi.fn(answerAppIconCall);
    windowOverLink({ appIcon: ask });
    const rendered = await renderAppIcon(dir, 'icon.png', pixels);
    expect(ask).toHaveBeenCalledWith({ base64: bytes.toString('base64'), pixels });
    expect(decode).toHaveBeenCalledWith(bytes);
    expect(resize).toHaveBeenCalledWith({ width: pixels, height: pixels, quality: 'best' });
    expect(rendered).toEqual({ dataUrl: 'data:image/png;base64,b3V0cHV0' });
    windowOverLink(null);
    Object.defineProperty(process.versions, 'electron', { value: '45', configurable: true });
    expect(await renderAppIcon(dir, 'icon.png', pixels)).toEqual(rendered);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('keeps file validation in the account and rejects arbitrary paths, sizes and oversized window payloads', async () => {
    const dir = fixture();
    const ask = vi.fn(answerAppIconCall);
    windowOverLink({ appIcon: ask });
    const oversized = Buffer.alloc(MAX_ICON_BYTES + 1);
    writeFileSync(join(dir, 'large.png'), oversized);
    for (const path of ['icon.svg', '../app.png', 'large.png']) {
      expect(await renderAppIcon(dir, path)).toHaveProperty('reason');
    }
    expect(ask).not.toHaveBeenCalled();
    for (const request of [{ path: 'x.png', pixels: 32 }, { base64: 'YQ==', pixels: 4000 },
      { base64: oversized.toString('base64'), pixels: 88 }]) {
      expect(await answerAppIconCall(request)).toHaveProperty('reason');
    }
    expect(decode).not.toHaveBeenCalled();
  });

  it('can list the App while detached and request the icon again after reconnecting', async () => {
    const dir = fixture();
    writeFileSync(join(dir, 'icon.png'), 'input');
    const ask = vi.fn().mockRejectedValueOnce(new Error('window_absent')).mockResolvedValueOnce({ dataUrl: 'data:image/png;base64,b3V0cHV0' });
    windowOverLink({ appIcon: ask });
    expect(await renderAppIcon(dir, 'icon.png')).toMatchObject({ transient: true, reason: expect.stringContaining('window_absent') });
    expect(await renderAppIcon(dir, 'icon.png')).toHaveProperty('dataUrl');
  });
});
