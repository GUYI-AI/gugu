import { autorun } from 'mobx';
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppCommand, CommandProvider } from './types';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  showModal: vi.fn(),
  register: vi.fn(),
  aModalIsOpen: vi.fn(),
  dismissOpenModal: vi.fn(),
  navigation: {
    currentViewId: 'home',
    viewParamsStore: {} as Record<string, unknown>,
  },
}));

vi.mock('@renderer/features/sidebar/session-keyboard-nav', () => ({ sessionKeyboardNav: { startRename: vi.fn() } }));
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: {
    navigation: {
      get currentViewId() {
        return mocks.navigation.currentViewId;
      },
      get viewParamsStore() {
        return mocks.navigation.viewParamsStore;
      },
      navigate: mocks.navigate,
      lastNonLibraryView: 'home',
    },
    history: { canGoBack: false, canGoForward: false, back: vi.fn(), forward: vi.fn() },
  },
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ appState: (await import('@renderer/lib/stores/app-state')).appState, bindAppState: () => {} }));
vi.mock('@renderer/lib/modal/modal-provider', () => ({ showModal: mocks.showModal }));
vi.mock('@renderer/lib/modal/modal-open', () => ({ aModalIsOpen: mocks.aModalIsOpen, dismissOpenModal: mocks.dismissOpenModal }));
vi.mock('./registry', () => ({ commandRegistry: { register: mocks.register } }));
vi.mock('@renderer/lib/components/nav-buttons', () => ({ applyHistoryEntry: vi.fn() }));
vi.mock('@renderer/lib/open-shell-settings', () => ({ openShellSettings: vi.fn() }));
vi.mock('@renderer/lib/open-shell-feedback', () => ({ openShellFeedback: vi.fn() }));
vi.mock('@renderer/lib/theme/host-theme', () => ({ toggleHostTheme: vi.fn() }));

import { setupAppCommandProvider } from './app-commands';

function appCommands(doc?: Document): AppCommand[] {
  setupAppCommandProvider();
  const provider = mocks.register.mock.calls.at(-1)?.[0] as CommandProvider;
  return provider.getCommands(doc);
}

it('updates the same command list when the feedback capability arrives late', () => {
  setupAppCommandProvider();
  const provider = mocks.register.mock.calls.at(-1)?.[0] as CommandProvider;
  const answers: boolean[] = [];
  const stop = autorun(() => {
    answers.push(provider.getCommands().some(command => command.id === 'app.giveFeedback'));
  });
  try {
    resetInstallationCapabilitiesForTest(null);
    resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['feedback']) });
    resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['billing']) });
    expect(answers).toEqual([true, false, true, false]);
  } finally { stop(); }
});

describe('app.newTask (⌘N / command palette "New Task")', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // #5690: it used to open `taskModal`, the old title + linked-issue dialog that
  // behavior session-resume says must not exist. New tasks start from a first message.
  it('goes to the new task page from a session instead of opening the old create dialog', () => {
    mocks.navigation.currentViewId = 'session';
    mocks.navigation.viewParamsStore = { session: { projectId: 'project-1', sessionId: 'task-1' } };

    const newSession = appCommands().find((command) => command.id === 'app.newSession');
    expect(newSession).toBeDefined();
    newSession!.execute();

    expect(mocks.navigate).toHaveBeenCalledWith('new-session');
    expect(mocks.showModal).not.toHaveBeenCalled();
  });

  // gugu-dev#181 ⑯ 哪一页都有(⌘K 面板的建议操作在哪一页都是那几项):侧栏「新建会话」那一行,去新建会话页。
  it('from home goes to the new task page', () => {
    mocks.navigation.currentViewId = 'home';
    mocks.navigation.viewParamsStore = {};

    appCommands().find((command) => command.id === 'app.newSession')!.execute();
    expect(mocks.navigate).toHaveBeenCalledWith('new-session');
  });
});

it('closes a pop-out even if the main window has an open sheet', () => {
  const popOut = { defaultView: { close: vi.fn() } } as unknown as Document;
  mocks.aModalIsOpen.mockImplementation(doc => doc === globalThis.document);
  try {
    appCommands(popOut).find(command => command.id === 'app.closeWindow')!.execute();
    expect(popOut.defaultView!.close).toHaveBeenCalledOnce();
    expect(mocks.dismissOpenModal).not.toHaveBeenCalled();

    appCommands().find(command => command.id === 'app.closeWindow')!.execute();
    expect(mocks.dismissOpenModal).toHaveBeenCalledOnce();
    expect(popOut.defaultView!.close).toHaveBeenCalledOnce();
  } finally {
    mocks.aModalIsOpen.mockReset();
    mocks.dismissOpenModal.mockReset();
  }
});
