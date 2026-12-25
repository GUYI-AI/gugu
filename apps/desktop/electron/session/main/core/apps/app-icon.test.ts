import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_ICON_PIXELS, ICON_PIXELS, MAX_ICON_BYTES } from '@shared/extensions/app-icon';
import { renderAppIcon, setAppIconHost } from './app-icon';

const decode = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ nativeImage: { createFromBuffer: decode } }));

const dirs: string[] = [];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'gugu-ext-icon-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  setAppIconHost('server');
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
  it.each([ICON_PIXELS, APP_ICON_PIXELS])('are drawn by Electron at %d px', async (pixels) => {
    const dir = fixture();
    const bytes = Buffer.from('input');
    writeFileSync(join(dir, 'icon.png'), bytes);
    const resize = vi.fn(() => ({ toPNG: () => Buffer.from('output') }));
    decode.mockReturnValue({ isEmpty: () => false, resize });
    setAppIconHost('window');
    expect(await renderAppIcon(dir, 'icon.png', pixels)).toEqual({ dataUrl: 'data:image/png;base64,b3V0cHV0' });
    expect(decode).toHaveBeenCalledWith(bytes);
    expect(resize).toHaveBeenCalledWith({ width: pixels, height: pixels, quality: 'best' });
  });

  it('refuses another type, a path outside the App and an oversized file before decoding anything', async () => {
    const dir = fixture();
    setAppIconHost('window');
    writeFileSync(join(dir, 'large.png'), Buffer.alloc(MAX_ICON_BYTES + 1));
    for (const path of ['icon.svg', '../app.png', 'large.png']) {
      expect(await renderAppIcon(dir, path)).toHaveProperty('reason');
    }
    expect(decode).not.toHaveBeenCalled();
  });
});
