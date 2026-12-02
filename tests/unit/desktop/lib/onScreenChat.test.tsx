// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// The host says the app is in front (any Gugu window focused, electron main).
vi.mock('../../../../apps/desktop/src/platform', async (original) => {
  const actual = await original<typeof import('../../../../apps/desktop/src/platform')>();
  return { ...actual, platform: { ...actual.platform, subscribeAppActive: (listener: (active: boolean) => void) => { listener(true); return () => {}; } } };
});

import { chatOnScreen, isChatOnScreen, useReportChatOnScreen } from '../../../../apps/desktop/src/lib/onScreenChat';

/**
 * A conversation can be shown in the main window and another in a window of its own at once (单独成窗 B,
 * 刘威、yangchichi 12-01): with any Gugu window in front, every shown one counts as seen; "the current one"
 * (catch-up first, the search's default) is the one in the focused window.
 */
let auxFocused = false;
const auxDocument = { hasFocus: () => auxFocused } as unknown as Document;

function Reporter({ chatId, doc }: { chatId: string; doc: Document | null }) {
  useReportChatOnScreen(chatId, doc);
  return null;
}

describe('onScreenChat with a conversation in a window of its own', () => {
  let root: Root;
  beforeEach(() => {
    root = createRoot(document.createElement('div'));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
  });

  it('counts both shown conversations as seen, and the focused window picks the current one', () => {
    act(() => root.render(<><Reporter chatId="main-chat" doc={null} /><Reporter chatId="window-chat" doc={auxDocument} /></>));
    expect(isChatOnScreen('main-chat')).toBe(true);
    expect(isChatOnScreen('window-chat')).toBe(true);
    expect(isChatOnScreen('elsewhere')).toBe(false);

    auxFocused = false;
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    expect(chatOnScreen(), 'main window focused: its conversation, though the window reported last').toBe('main-chat');

    auxFocused = true;
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    expect(chatOnScreen()).toBe('window-chat');

    auxFocused = false;
    expect(chatOnScreen(), 'no window focused: the last reported').toBe('window-chat');
  });
});
