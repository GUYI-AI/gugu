import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guide = 'Use the existing decision and outlets documented in notificationModels.shouldNotify; do not add an independent alert path.';
const outlets: Record<string, string> = {
  'apps/desktop/electron/session/main/core/agent-hooks/notification.ts': 'Agent waits, decided by shouldNotify; banner owns sound.',
  'apps/desktop/electron/session/main/core/apps/app-notifications.ts': 'Explicit App/device banners obey grants, preferences and the shared limiter.',
  'apps/desktop/electron/main.ts': 'Desktop platform badge and taskbar overlay.',
  'apps/desktop/electron/app-notification-host.ts': 'Desktop banners use the notification gate, including tray, auth expiry and password vault notices.',
  'apps/desktop/src/lib/sync/alerts.ts': 'Chat banners decided by shouldNotify.',
  'apps/desktop/src/store/chat.tsx': 'Badge counts chatAttention().askingYou.',
  'apps/desktop/src/lib/agent-wait/agent-wait-banner.ts': 'Agent waits seen through session lists (the phone watcher; the desktop for other machines), decided by agent-watch-alerts.',
  'apps/desktop/src/lib/diagnostics/notificationDiagnostics.ts': 'Exception: person pressed the test-notification button.',
  'apps/desktop/src/platform/electron.ts': 'Platform bridge implementation.',
  'apps/desktop/src/platform/phoneNotificationOutlet.ts': 'Shared Android/iOS OS outlet; existing decisions retain platform permission and sound policy.',
};
const captureOnlyAudio: Record<string, string> = {
  'apps/desktop/src/lib/voice/microphone.ts': 'Microphone PCM capture uses an AudioContext with a silent worklet output; it does not produce notification sound (pcm-worklet.test.ts).',
};
const voiceCallAudio = 'apps/desktop/src/session/renderer/features/sessions/voice-call/voice-call.ts';
const outlet = /\bnew (electron\.)?Notification\(|\.showNotification\(|LocalNotifications\.schedule\(|\bsetBadgeCount\(|\.setBadge\(|setOverlayIcon\(|flashFrame\(|requestUserAttention\(|dock\.bounce\(|\bnew Audio\(/;
const audioContext = /\bnew AudioContext\(/;

function sources(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', 'tests', 'test', '__tests__'].includes(entry.name)) return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.d\.ts$|\.(test|spec)\./.test(entry.name) ? [path] : [];
  });
}

describe('notification outlets', () => {
  it('has exactly the reviewed notification outlets and tracks audio contexts separately', () => {
    const roots = ['apps/desktop/src', 'apps/desktop/electron', ...readdirSync(join(root, 'packages')).map((name) => `packages/${name}/src`)];
    const files = roots.flatMap((directory) => sources(join(root, directory)))
      .map((file) => ({ path: relative(root, file).replaceAll('\\', '/'), source: readFileSync(file, 'utf8') }));
    const matching = (pattern: RegExp) => files.filter(({ source }) => pattern.test(source)).map(({ path }) => path).sort();
    expect(matching(outlet), guide).toEqual(Object.keys(outlets).sort());
    // The call context handles microphone and speech output during a person's active call.
    // Its source still participates in the notification outlet assertion above.
    expect(matching(audioContext)).toEqual([...Object.keys(captureOnlyAudio), voiceCallAudio].sort());
    for (const reason of [...Object.values(outlets), ...Object.values(captureOnlyAudio)]) expect(reason.trim()).not.toBe('');
  });

  it('keeps every automatic decision site on the shared notification model', () => {
    for (const path of [
      'apps/desktop/electron/session/main/core/agent-hooks/notification.ts',
      'apps/desktop/src/lib/sync/alerts.ts',
      'apps/desktop/src/lib/agent-wait/agent-watch-alerts.ts',
      'apps/desktop/src/store/chat.tsx',
      // The unread badge's one sum (the tray badge and each account process take it): chatAttention underneath.
      'packages/core/src/shared/chat-list/attention.ts',
    ]) {
      expect(readFileSync(join(root, path), 'utf8'), `${path}: ${guide}`)
        .toMatch(/import\s*{[^}]*\bshouldNotify\b[^}]*}\s*from\s*['"][^'"]*notificationModels['"]|import\s*{[^}]*\bchatAttention\b[^}]*}\s*from\s*['"][^'"]*chatModels['"]|import\s*{[^}]*\bbadgeOf\b[^}]*}\s*from\s*['"][^'"]*chat-list\/attention['"]/s);
    }
  });
});
