import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { APP_ICON_PIXELS } from '@shared/extensions/app-icon';
import { renderExtensionIcon } from './extension-icon';

// A gugu server is this process without Electron: its nativeImage decodes nothing, so every App on a remote server was
// listed with no icon (the Installed list drew a blank plate). There sharp re-encodes it, as it draws the server's previews.
describe('an App icon outside Electron (the gugu server)', () => {
  it('is re-encoded by sharp at the asked size, and a file that is no image keeps the generic mark', async () => {
    expect(process.versions.electron).toBeUndefined();
    const dir = mkdtempSync(join(tmpdir(), 'gugu-ext-icon-'));
    writeFileSync(join(dir, 'app.png'), await sharp({ create: { width: 3, height: 5, channels: 4, background: '#3366ff' } }).png().toBuffer());
    writeFileSync(join(dir, 'fake.png'), 'not an image');

    const rendered = await renderExtensionIcon(dir, 'app.png', APP_ICON_PIXELS);
    if (!('dataUrl' in rendered)) throw new Error(rendered.reason);
    expect(rendered.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    const drawn = await sharp(Buffer.from(rendered.dataUrl.split(',')[1]!, 'base64')).metadata();
    expect([drawn.format, drawn.width, drawn.height]).toEqual(['png', APP_ICON_PIXELS, APP_ICON_PIXELS]);

    expect(await renderExtensionIcon(dir, 'fake.png')).toEqual({ reason: 'icon is not an image the host can decode' });
  });
});
