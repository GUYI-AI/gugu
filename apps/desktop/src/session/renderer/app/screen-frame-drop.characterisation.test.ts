// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SCREEN_CONTENT_DRAG_TYPE, type DraggedScreenContent } from '@renderer/lib/drag-screen-content';
import { screenDropHandlers } from './screen-frame';
import type { BlockDrop, MentionDrop } from './screen-layout-actions';

const layout = vi.hoisted(() => ({
  resolve: vi.fn<(x: number, y: number, content: DraggedScreenContent) => BlockDrop | null>(),
  preview: vi.fn<(value: BlockDrop | MentionDrop | null) => void>(),
  drop: vi.fn<(target: BlockDrop, content: DraggedScreenContent) => void>(),
}));
vi.mock('./screen-layout-actions', async original => ({
  ...await original<object>(),
  resolveBlockDrop: layout.resolve,
  setBlockDropPreview: layout.preview,
  dropOnScreen: layout.drop,
}));

const session: DraggedScreenContent = { kind: 'session', sessionId: 'from', projectId: 'project', title: 'From' };
const app: DraggedScreenContent = { kind: 'app', tabKind: 'notes', title: 'Notes' };
const edge: BlockDrop = { blockId: 'target', edge: 'left' };
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  layout.resolve.mockReturnValue(null);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
});

async function mount(enabled = true, targetSession = 'other') {
  const bubbled = vi.fn();
  await act(async () => {
    root.render(createElement('div', { onDragOver: bubbled, onDrop: bubbled },
      createElement('section', { ...screenDropHandlers(enabled), 'data-screen-page': 'target' },
        createElement('div', { 'data-session-chat-surface': '', 'data-session-chat-session-id': targetSession },
          createElement('div', { 'data-slot': 'composer-bar' }, createElement('span', { id: 'composer' })),
          createElement('span', { id: 'body' }),
        ),
      ),
    ));
  });
  return {
    bubbled,
    body: container.querySelector('#body')!,
    composer: container.querySelector('#composer')!,
  };
}

function send(target: Element, kind: 'dragover' | 'drop' | 'dragleave', content?: DraggedScreenContent, relatedTarget?: EventTarget) {
  const dataTransfer = {
    types: content ? [SCREEN_CONTENT_DRAG_TYPE] : [],
    getData: () => JSON.stringify(content),
    dropEffect: 'none',
  };
  const event = new MouseEvent(kind, { bubbles: true, cancelable: true, clientX: 20, clientY: 30, relatedTarget });
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  target.dispatchEvent(event);
  return { event, dataTransfer };
}

it('leaves drags outside the workspace format alone', async () => {
  const { body, bubbled } = await mount();
  expect(send(body, 'dragover').event.defaultPrevented).toBe(false);
  expect(send(body, 'drop').event.defaultPrevented).toBe(false);
  expect(bubbled).toHaveBeenCalledTimes(2);
  expect(layout.resolve).not.toHaveBeenCalled();
  expect(layout.preview).not.toHaveBeenCalled();
});

it('does not claim workspace drags when screen drop is disabled', async () => {
  const { body, bubbled } = await mount(false);
  layout.resolve.mockReturnValue(edge);
  expect(send(body, 'dragover', session).event.defaultPrevented).toBe(false);
  expect(send(body, 'drop', session).event.defaultPrevented).toBe(false);
  expect(bubbled).toHaveBeenCalledTimes(2);
  expect(layout.resolve).not.toHaveBeenCalled();
});

it('previews and claims an App edge even when the pointer crosses a composer', async () => {
  const { composer, bubbled } = await mount();
  layout.resolve.mockReturnValue(edge);
  const over = send(composer, 'dragover', app);
  expect(over.event.defaultPrevented).toBe(true);
  expect(over.dataTransfer.dropEffect).toBe('move');
  expect(layout.resolve).toHaveBeenCalledWith(20, 30, app);
  expect(layout.preview).toHaveBeenLastCalledWith(edge);

  expect(send(composer, 'drop', app).event.defaultPrevented).toBe(true);
  expect(layout.preview).toHaveBeenLastCalledWith(null);
  expect(layout.drop).toHaveBeenCalledExactlyOnceWith(edge, app);
  expect(bubbled).not.toHaveBeenCalled();
});

it('previews a mention in another composer and leaves its native drop to that composer', async () => {
  const { composer, bubbled } = await mount();
  expect(send(composer, 'dragover', session).event.defaultPrevented).toBe(false);
  expect(layout.resolve).not.toHaveBeenCalled();
  expect(layout.preview).toHaveBeenLastCalledWith({ blockId: 'target', mention: { sessionId: 'other' } });
  expect(send(composer, 'drop', session).event.defaultPrevented).toBe(false);
  expect(layout.preview).toHaveBeenLastCalledWith(null);
  expect(layout.drop).not.toHaveBeenCalled();
  expect(bubbled).toHaveBeenCalledTimes(2);
});

it('omits a self-mention and clears preview only on a drag leaving the workspace element', async () => {
  const { body, composer } = await mount(true, 'from');
  send(body, 'dragover', session);
  expect(layout.preview).toHaveBeenCalledExactlyOnceWith(null);
  layout.preview.mockClear();
  send(body, 'dragleave', session, composer);
  expect(layout.preview).not.toHaveBeenCalled();
  send(body, 'dragleave', session, document.body);
  expect(layout.preview).toHaveBeenCalledExactlyOnceWith(null);
});
