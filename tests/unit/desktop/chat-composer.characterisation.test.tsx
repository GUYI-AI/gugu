// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatComposer, type ChatComposerProps } from '../../../packages/session-ui/src/react/components/chat-composer';
import type { PromptEditorProps, PromptEditorRef } from '../../../packages/session-ui/src/react/components/prompt-editor/types';
import { MessageProvider } from '../../../packages/session-ui/src/react/localization/message-provider';

vi.mock('../../../packages/session-ui/src/react/components/prompt-editor/prompt-editor', async () => {
  const { forwardRef, useImperativeHandle, useRef } = await import('react');
  return { PromptEditor: forwardRef<PromptEditorRef, PromptEditorProps>((props, ref) => {
    const node = useRef<HTMLDivElement>(null);
    const getText = () => node.current?.textContent ?? '';
    const setText = (text: string) => {
      if (node.current) node.current.textContent = text;
      props.onChange?.(text);
    };
    useImperativeHandle(ref, () => ({
      beginDictation: () => null,
      getText,
      setText,
      focus: () => node.current?.focus(),
      clear: () => setText(''),
      isEmpty: () => getText() === '',
      isComposing: () => false,
      insertText: vi.fn(),
      insertMention: vi.fn(),
      prependMention: vi.fn(),
      removeMention: vi.fn(),
      setMentionPending: vi.fn(),
      inlineImageIds: () => [],
      insertInlineImages: vi.fn(),
      updateInlineImages: vi.fn(),
    }));
    return (
      <div ref={node} data-testid="editor" contentEditable={!props.disabled}
        data-clear-on-submit={props.clearOnSubmit} tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void props.onSubmit?.(getText());
        }}
      />
    );
  }) };
});

const translate = (key: string) => key;
const editorApiRef = createRef<PromptEditorRef>();
let root: Root;
let container: HTMLDivElement;
let submit: ReturnType<typeof vi.fn<(text: string) => void>>;

function node<T extends Element = HTMLElement>(selector: string): T {
  const element = container.querySelector<T>(selector);
  if (!element) throw new Error(`Composer element missing: ${selector}`);
  return element;
}

async function render(props: Partial<ChatComposerProps> = {}) {
  await act(async () => root.render(
    <MessageProvider locale="en" translate={translate}>
      <ChatComposer onSubmit={submit} editorApiRef={editorApiRef} {...props} />
    </MessageProvider>,
  ));
}

async function dispatch(element: Element, event: Event) {
  await act(async () => { element.dispatchEvent(event); });
}

function dragEvent(type: string, transfer: object) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: transfer });
  return event;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  submit = vi.fn();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('ChatComposer wiring', () => {
  it('uses the composer slots without adding a layer around the editor or action groups', async () => {
    await render();
    const composer = node('[data-slot="composer"]');
    const bar = node('[data-slot="composer-bar"]');
    const editor = node('[data-slot="composer-input"]');
    const toolbar = node('[data-slot="composer-toolbar"]');
    // The approval card hides the inputs without unmounting them: one display:contents wrapper, no box of its own.
    const inputs = node('[data-slot="composer-inputs"]');
    expect(inputs.parentElement).toBe(composer);
    expect(getComputedStyle(inputs).display).toBe('contents');
    expect(bar.parentElement).toBe(inputs);
    expect(editor.parentElement).toBe(bar);
    expect(toolbar.parentElement).toBe(bar);
    expect(node('[data-testid="editor"]').parentElement).toBe(editor);
    expect(Array.from(toolbar.children).map((child) => child.getAttribute('data-slot')))
      .toEqual(['composer-actions-start', 'composer-actions-end']);
  });

  it('opens a local queue edit, saves through Enter, and restores the draft', async () => {
    const onEdit = vi.fn();
    await render({
      queuedPrompts: [{ id: 'queued-1', text: 'first queued prompt', origin: 'manual' }],
      onEditQueuedPrompt: onEdit,
      onDeleteQueuedPrompt: vi.fn(),
      onReorderQueuedPrompts: vi.fn(),
      onSendQueuedPromptNow: vi.fn(),
    });
    await act(async () => editorApiRef.current?.setText('draft before editing'));
    await act(async () => node<HTMLButtonElement>('button[aria-label="composer.editQueuedPrompt"]').click());
    expect(editorApiRef.current?.getText()).toBe('first queued prompt');
    expect(node('[data-testid="editor"]').getAttribute('data-clear-on-submit')).toBe('false');

    await act(async () => editorApiRef.current?.setText('updated queue item'));
    await dispatch(node('[data-testid="editor"]'), new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onEdit).toHaveBeenCalledExactlyOnceWith('queued-1', 'updated queue item');
    expect(submit).not.toHaveBeenCalled();
    expect(editorApiRef.current?.getText()).toBe('draft before editing');
  });

  it('ignores composing Escape and sends ordinary Escape to the controlled edit handler', async () => {
    const finish = vi.fn();
    const change = vi.fn();
    const options = { onFinishQueuedPromptEdit: finish, onChangeQueuedPromptEdit: change };
    await render({ ...options, queuedPromptEdit: { id: 'queued-2', text: 'queued text', originalDraftText: 'saved draft' } });
    await act(async () => editorApiRef.current?.setText('typing a replacement'));
    expect(change).toHaveBeenLastCalledWith('typing a replacement');

    const editor = node('[data-testid="editor"]');
    await dispatch(editor, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }));
    expect(finish).not.toHaveBeenCalled();
    await dispatch(editor, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(finish).toHaveBeenCalledExactlyOnceWith(null);
    await render({ ...options, queuedPromptEdit: null });
    expect(editorApiRef.current?.getText()).toBe('saved draft');
  });

  it('sends attachment-only requests through the working-session callback', async () => {
    const whileWorking = vi.fn();
    await render({
      attachments: [{ id: 'doc', name: 'notes.txt', kind: 'file' }],
      isWorking: true,
      onSubmitWhileWorking: whileWorking,
    });

    const send = node<HTMLButtonElement>('button[aria-label="composer.sendMessage"]');
    expect(send.disabled).toBe(false);
    await act(async () => send.click());
    expect(whileWorking).toHaveBeenCalledExactlyOnceWith('', 'enter');
    expect(submit).not.toHaveBeenCalled();
  });

  it('keeps a pending phone Send from turning a retargeted click into Stop', async () => {
    const commit = Promise.withResolvers<void>();
    const onSubmit = vi.fn(() => commit.promise);
    const onStop = vi.fn();
    const props = { mobile: true, phoneActions: true, onSubmit, onStop };
    await render(props);
    await act(async () => editorApiRef.current?.setText('send once'));
    await act(async () => node<HTMLButtonElement>('button[aria-label="composer.sendMessage"]').click());
    await render({ ...props, isWorking: true });
    const pending = node<HTMLButtonElement>('button[aria-label="composer.sendMessage"]');
    expect(pending.disabled).toBe(true);
    expect(container.querySelector('[data-composer-action="stop"]')).toBeNull();
    await act(async () => editorApiRef.current?.clear());
    expect(container.querySelector('[data-composer-action="stop"]')).toBeNull();
    await act(async () => commit.resolve());
    const stop = node<HTMLButtonElement>('[data-composer-action="stop"]');
    await dispatch(stop, new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(onStop).not.toHaveBeenCalled();
    await dispatch(stop, new MouseEvent('click', { bubbles: true, detail: 0 }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('send once');
  });

  it('hands matching internal drops to the host before looking at files', async () => {
    const onDataDropped = vi.fn();
    const onFilesDropped = vi.fn();
    const onImageFilesDropped = vi.fn();
    await render({ dataDropTypes: ['application/x-gugu-test'], onDataDropped, onFilesDropped, onImageFilesDropped });
    const bar = node('[data-slot="composer-bar"]');
    const readFiles = vi.fn(() => []);
    const transfer = { types: ['application/x-gugu-test'] };
    Object.defineProperty(transfer, 'files', { get: readFiles });

    await dispatch(bar, dragEvent('dragover', transfer));
    expect(bar.hasAttribute('data-drag-active')).toBe(true);
    const drop = dragEvent('drop', transfer);
    await dispatch(bar, drop);
    expect(drop.defaultPrevented).toBe(true);
    expect(bar.hasAttribute('data-drag-active')).toBe(false);
    expect(onDataDropped).toHaveBeenCalledOnce();
    expect(onDataDropped.mock.calls[0]?.[0]).toBe(transfer);
    expect(readFiles).not.toHaveBeenCalled();
    expect(onFilesDropped).not.toHaveBeenCalled();
    expect(onImageFilesDropped).not.toHaveBeenCalled();
  });

  it('routes pasted images and ordinary files separately without consuming text', async () => {
    const onImageFilesDropped = vi.fn();
    const onFilesDropped = vi.fn();
    await render({ onImageFilesDropped, onFilesDropped });
    const image = new File(['image'], 'one.png', { type: 'image/png' });
    const document = new File(['words'], 'two.txt', { type: 'text/plain' });
    const clipboard = {
      types: ['Files', 'text/plain'],
      items: [image, document].map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    };
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: clipboard });

    await dispatch(node('[data-testid="editor"]'), paste);
    expect(paste.defaultPrevented).toBe(false);
    expect(onImageFilesDropped).toHaveBeenCalledExactlyOnceWith([image], 'paste');
    expect(onFilesDropped).toHaveBeenCalledExactlyOnceWith([document]);
  });
});
