// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readComposerVerb, setComposerVerb } from '@/lib/composerVerbBridge';
import { useFloatingCardKeys, useFloatingCardShown } from './floating-card-keys';

/**
 * #36(81 条核对):卡上写着「直接打字或按 Esc,它就收起」,按 Esc 却不收 —— 输入框里的 Esc 被会话键盘导航
 * (document 上的监听)处理完就停止冒泡,卡的监听等不到。卡浮着时 Esc 只收卡;卡没浮着时 Esc 照旧归键盘导航。
 */

let container: HTMLDivElement;
let root: Root;
let navSaw: string[];
const nav = (event: KeyboardEvent) => {
  // 与会话键盘导航同一个位置、同一种处理:document 上接住,处理完停止冒泡。
  navSaw.push(event.key);
  event.preventDefault();
  event.stopPropagation();
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  navSaw = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  document.addEventListener('keydown', nav);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.removeEventListener('keydown', nav);
  vi.unstubAllGlobals();
});

function Dock({ cardShown, hideCard }: { cardShown: boolean; hideCard: () => void }) {
  const dockRef = useRef<HTMLDivElement>(null);
  useFloatingCardKeys(cardShown, hideCard, dockRef);
  return <div ref={dockRef}><div data-region="composer"><div contentEditable data-testid="prompt-editor" tabIndex={0} /></div></div>;
}

function escapeInEditor(): void {
  const editor = container.querySelector('[data-testid="prompt-editor"]') as HTMLElement;
  editor.focus();
  editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

describe('the floating folder card, typing and Escape', () => {
  it('puts the card away and keeps that Escape from the keyboard navigation', () => {
    const hideCard = vi.fn();
    act(() => root.render(<Dock cardShown hideCard={hideCard} />));
    escapeInEditor();
    expect(hideCard).toHaveBeenCalledTimes(1);
    expect(navSaw).toEqual([]);
  });

  it('keeps the card while typing and sends the keys to the new-task box (owner 10-26)', () => {
    const hideCard = vi.fn();
    act(() => root.render(<Dock cardShown hideCard={hideCard} />));
    const editor = container.querySelector('[data-testid="prompt-editor"]') as HTMLElement;
    editor.focus();
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
    expect(hideCard).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor);
  });

  it('leaves Escape to the keyboard navigation when no card floats', () => {
    const hideCard = vi.fn();
    act(() => root.render(<Dock cardShown={false} hideCard={hideCard} />));
    escapeInEditor();
    expect(hideCard).not.toHaveBeenCalled();
    expect(navSaw).toEqual(['Escape']);
  });

  it.each(['a', 'Escape'])('leaves %s to another text field while the card floats', (key) => {
    const hideCard = vi.fn();
    act(() => root.render(<><Dock cardShown hideCard={hideCard} /><input data-testid="other-input" /></>));
    const input = container.querySelector<HTMLInputElement>('[data-testid="other-input"]')!;
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    expect(hideCard).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(navSaw).toEqual([key]);
  });

  it('still directs unowned typing to the dock without hiding the card', () => {
    const hideCard = vi.fn();
    act(() => root.render(<Dock cardShown hideCard={hideCard} />));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(container.querySelector('[data-testid="prompt-editor"]'));
    expect(hideCard).not.toHaveBeenCalled();
  });
});

describe('the floating folder card comes back when 「新任务」 is chosen again', () => {
  function Shown({ chatId }: { chatId: string }) {
    const [shown, hide] = useFloatingCardShown(chatId);
    return <button type="button" data-shown={String(shown)} onClick={hide} />;
  }
  const shown = () => container.querySelector('button')!.dataset.shown;

  it('hides for the request it was put away on, floats up on the next one (also while the box already is a new task)', () => {
    act(() => setComposerVerb('chat-card', 'task'));
    act(() => root.render(<Shown chatId="chat-card" />));
    expect(shown()).toBe('true');
    act(() => container.querySelector('button')!.click());
    expect(shown()).toBe('false');
    // The sidebar's 「创建智能体」 again: the box is still a new task, the card floats up again.
    act(() => setComposerVerb('chat-card', 'task'));
    expect(shown()).toBe('true');
    act(() => setComposerVerb('chat-card', null));
  });

  it('stays put away after leaving the group and remounting its dock, until a new request', () => {
    const chatId = 'chat-card-remount';
    act(() => setComposerVerb(chatId, 'task'));
    act(() => root.render(<Shown chatId={chatId} />));
    expect(shown()).toBe('true');
    act(() => container.querySelector('button')!.click());
    expect(shown()).toBe('false');

    act(() => root.render(null));
    act(() => root.render(<Shown chatId="another-group" />));
    act(() => root.render(null));
    act(() => root.render(<Shown chatId={chatId} />));
    expect(readComposerVerb(chatId)).toBe('task');
    expect(shown()).toBe('false');

    act(() => setComposerVerb(chatId, 'task'));
    expect(shown()).toBe('true');
    act(() => setComposerVerb(chatId, null));
  });

  it('keeps each group’s dismissal separate when the same dock changes groups', () => {
    const first = 'chat-card-first';
    const second = 'chat-card-second';
    act(() => {
      setComposerVerb(first, 'task');
      setComposerVerb(second, 'task');
      root.render(<Shown chatId={first} />);
    });
    act(() => container.querySelector('button')!.click());
    expect(shown()).toBe('false');

    act(() => root.render(<Shown chatId={second} />));
    expect(shown()).toBe('true');
    act(() => container.querySelector('button')!.click());
    act(() => setComposerVerb(first, 'task'));
    expect(shown()).toBe('false');
    act(() => root.render(<Shown chatId={first} />));
    expect(shown()).toBe('true');
    act(() => {
      setComposerVerb(first, null);
      setComposerVerb(second, null);
    });
  });
});
