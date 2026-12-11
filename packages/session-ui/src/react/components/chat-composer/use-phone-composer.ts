import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { compactPhoneEditor, growPhoneEditor, releasePhoneEditorContainingBlocks } from './phone-editor-viewport';

// Keep testing the inline width after the layout widens, or the same line could oscillate between the two modes.
// The inline text width is the bar's less its 16px text inset and the keys' --gg-phone-draft-inline-end.
function exceedsInlineChatWidth(root: HTMLElement, editor: HTMLElement): boolean {
  const bar = root.querySelector('[data-slot="composer-bar"]');
  if (!bar) return false;
  const inlineWidth = bar.clientWidth - 16 - Number.parseFloat(getComputedStyle(root).getPropertyValue('--gg-phone-draft-inline-end'));
  const range = document.createRange();
  range.selectNodeContents(editor.firstElementChild ?? editor);
  return range.getBoundingClientRect().width > inlineWidth + 0.5;
}

/** Layout changes keep the mounted ProseMirror view, DOM selection and IME session intact. */
export function usePhoneComposer(mobile: boolean, root: RefObject<HTMLDivElement | null>, chatDraft = false) {
  const [expanded, setExpanded] = useState(false);
  // The key says what it does next as soon as it is pressed, while the editor is still folding.
  const [folding, setFolding] = useState(false);
  const [multiline, setMultiline] = useState(false);
  const [attachmentRow, setAttachmentRow] = useState(false);
  const [hasText, setHasText] = useState(false);
  const expandedRef = useRef(false);
  const compact = useRef<DOMRect | null>(null);
  const motion = useRef<Animation[]>([]);
  const stopMotion = useCallback(() => { for (const part of motion.current) part.cancel(); motion.current = []; }, []);
  const endComposition = useRef<(() => void) | null>(null);
  const onDocumentClear = useCallback(() => endComposition.current?.(), []);

  useLayoutEffect(() => {
    if (!mobile) {
      expandedRef.current = false;
      setExpanded(false);
      root.current?.style.removeProperty('min-height');
      return;
    }
    const node = root.current;
    const editor = node?.querySelector<HTMLElement>('[contenteditable]');
    if (!node || !editor) return;
    const scrollport = chatDraft ? node.querySelector<HTMLElement>('[data-slot="composer-input"]') : null;
    const markScrolled = () => scrollport?.toggleAttribute('data-phone-editor-scrolled', scrollport.scrollTop > 1);
    markScrolled();
    scrollport?.addEventListener('scroll', markScrolled);
    let composing = false;
    const measure = () => {
      if (composing) return;
      const text = !!editor.textContent.trim();
      const line = Number.parseFloat(getComputedStyle(editor).lineHeight);
      // The expanded editor itself fills the panel. Its paragraph boxes describe the actual text lines.
      const boxes = Array.from(editor.children).map((child) => child.getBoundingClientRect()).filter((box) => box.height > 0);
      const height = boxes.length ? Math.max(...boxes.map((box) => box.bottom)) - Math.min(...boxes.map((box) => box.top)) : editor.getBoundingClientRect().height;
      setHasText(text);
      setMultiline(text && (height > line + 1 || (chatDraft && exceedsInlineChatWidth(node, editor))));
      setAttachmentRow(text && height > line * 2 + 1);
    };
    const start = () => { composing = true; };
    const end = () => { composing = false; queueMicrotask(measure); };
    // Losing focus or explicitly clearing the document ends the layout freeze even
    // if the IME never delivers compositionend to this editor.
    endComposition.current = end;
    measure();
    const observer = new ResizeObserver(measure);
    const content = new MutationObserver(measure);
    observer.observe(editor);
    if (chatDraft) observer.observe(node);
    content.observe(editor, { childList: true, subtree: true, characterData: true });
    editor.addEventListener('input', measure);
    editor.addEventListener('compositionstart', start);
    editor.addEventListener('compositionend', end);
    editor.addEventListener('blur', end);
    return () => {
      endComposition.current = null;
      observer.disconnect(); content.disconnect();
      scrollport?.removeEventListener('scroll', markScrolled);
      scrollport?.removeAttribute('data-phone-editor-scrolled');
      editor.removeEventListener('input', measure);
      editor.removeEventListener('compositionstart', start);
      editor.removeEventListener('compositionend', end);
      editor.removeEventListener('blur', end);
    };
  // The expanded editor changes its text insets when it first gets content.
  }, [mobile, root, hasText, chatDraft]);

  useLayoutEffect(() => {
    if (!mobile || !expanded) return;
    const node = root.current;
    if (!node) return;
    const viewport = window.visualViewport;
    const measure = () => {
      node.style.setProperty('--phone-editor-viewport-top', `${viewport?.offsetTop ?? 0}px`);
      node.style.setProperty('--phone-editor-viewport-height', `${viewport?.height ?? window.innerHeight}px`);
      node.style.setProperty('--phone-editor-viewport-left', `${viewport?.offsetLeft ?? 0}px`);
      node.style.setProperty('--phone-editor-viewport-width', `${viewport?.width ?? window.innerWidth}px`);
    };
    measure();
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    window.addEventListener('resize', measure);
    return () => {
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      for (const edge of ['top', 'height', 'left', 'width']) node.style.removeProperty(`--phone-editor-viewport-${edge}`);
    };
  }, [mobile, expanded, root]);

  useLayoutEffect(() => {
    if (!mobile || !expanded || !root.current) return;
    const restore = releasePhoneEditorContainingBlocks(root.current);
    if (chatDraft && compact.current) motion.current = growPhoneEditor(root.current, compact.current, 'normal');
    return () => { stopMotion(); restore(); };
  }, [mobile, expanded, root, chatDraft, stopMotion]);

  const collapse = () => {
    const node = root.current;
    const wasExpanded = expandedRef.current;
    expandedRef.current = false;
    const settle = () => {
      if (expandedRef.current) return;
      setFolding(false);
      setExpanded(false);
      node?.style.removeProperty('min-height');
    };
    if (!node || !chatDraft || !wasExpanded) { settle(); return; }
    setFolding(true);
    // Sending clears the draft right after this call; the next frame knows the card it shrinks to.
    requestAnimationFrame(() => {
      if (expandedRef.current || !node.isConnected) return;
      stopMotion();
      motion.current = growPhoneEditor(node, compactPhoneEditor(node), 'reverse');
      motion.current[0].onfinish = settle;
    });
  };
  const toggle = () => {
    if (expandedRef.current) { collapse(); return; }
    const node = root.current;
    if (node) node.style.minHeight = `${node.getBoundingClientRect().height}px`;
    if (node && !expanded) compact.current = node.querySelector('[data-slot="composer-bar"]')!.getBoundingClientRect();
    expandedRef.current = true;
    setFolding(false);
    if (node && expanded && chatDraft && compact.current) {
      stopMotion();
      motion.current = growPhoneEditor(node, compact.current, 'normal');
    }
    setExpanded(true);
  };
  return { expanded: mobile && expanded, folding, multiline: mobile && multiline, attachmentRow: mobile && attachmentRow, hasText: mobile && hasText, toggle, collapse, onDocumentClear };
}
