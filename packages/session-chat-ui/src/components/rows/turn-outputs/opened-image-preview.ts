import { createMemo, createResource, createSignal, onCleanup } from 'solid-js';
import { useCommands } from '@session-chat/components/contexts/CommandsContext';
import { HTML_RENDER_NEAR_MARGIN } from '@session-chat/core/html-render/page';
import type { OpenedOutput } from '@session-chat/model';
import { openedOutputKey } from '@session-chat/state/opened-outputs';

/**
 * The thumbnail of an image the agent opened (`readOutputImage`): read once its card comes near the viewport. Until then,
 * and when the host has none, the read fails or the bytes do not decode, `url` is undefined and the card keeps its icon.
 */
export function useOpenedImagePreview(image: () => OpenedOutput | undefined) {
  const commands = useCommands();
  const [near, setNear] = createSignal(false);
  const observe = (box: HTMLElement) => {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setNear(true);
      observer.disconnect();
    }, { rootMargin: HTML_RENDER_NEAR_MARGIN });
    observer.observe(box);
    onCleanup(() => observer.disconnect());
  };
  const wanted = createMemo(() => {
    const output = image();
    return near() && output && commands().readOutputImage ? output : undefined;
  }, undefined, { equals: (a, b) => a === b || (!!a && !!b && openedOutputKey(a) === openedOutputKey(b)) });
  const [bytes] = createResource(wanted, async (output) => {
    try {
      return await commands().readOutputImage?.(output) ?? null;
    } catch {
      return null;
    }
  });
  const [undecodable, setUndecodable] = createSignal(false);
  const url = createMemo(() => {
    const blob = bytes();
    if (!blob || undecodable()) return undefined;
    const objectUrl = URL.createObjectURL(blob);
    onCleanup(() => URL.revokeObjectURL(objectUrl));
    return objectUrl;
  });
  return { observe, url, undecodable: () => setUndecodable(true) };
}
