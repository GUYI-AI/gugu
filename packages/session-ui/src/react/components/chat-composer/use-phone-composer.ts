import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { holdsLayout } from './composer-preedit';
import { compactPhoneEditor, growPhoneEditor, releasePhoneEditorContainingBlocks } from './phone-editor-viewport';

// Keep testing the inline width after the layout widens, or the same line could oscillate between the two modes.
// The inline text width is the bar's less both tool insets.
function exceedsInlineChatWidth(root: HTMLElement, editor: HTMLElement): boolean {
  const bar = root.querySelector('[data-slot="composer-bar"]');
  if (!bar) return false;
  const style = getComputedStyle(root);
  const start = Number.parseFloat(style.getPropertyValue('--gg-phone-draft-inline-start')) || 16;
  const inlineWidth = bar.clientWidth - start - Number.parseFloat(style.getPropertyValue('--gg-phone-draft-inline-end'));
  const range = document.createRange();
  range.selectNodeContents(editor.firstElementChild ?? editor);
  return range.getBoundingClientRect().width > inlineWidth + 0.5;
}

/** Layout changes keep the mounted ProseMirror view, DOM selection and IME session intact. */
export function usePhoneComposer(
  mobile: boolean, root: RefObject<HTMLDivElement | null>, chatDraft: boolean,
  editor: RefObject<{ getText(): string; clear(): void; isEmpty(): boolean } | null>, hasAttachments: boolean,
) {
  const [expanded, setExpanded] = useState(false);
  // The key says what it does next as soon as it is pressed, while the editor is still folding.
  const [folding, setFolding] = useState(false);
  const [multiline, setMultiline] = useState(false);
  const [canExpand, setCanExpand] = useState(false);
  const [attachmentRow, setAttachmentRow] = useState(false);
  const [hasText, setHasText] = useState(false);
  const expandedRef = useRef(false);
  const compact = useRef<DOMRect | null>(null);
  const motion = useRef<Animation[]>([]);
  const draftUnchanged = useRef(false);
  const restoreAncestors = useRef(() => {});
  const stopMotion = useCallback(() => { for (const part of motion.current) part.cancel(); motion.current = []; }, []);

  const settle = useCallback(() => {
    if (expandedRef.current) return;
    setFolding(false);
    setExpanded(false);
  }, []);

  useLayoutEffect(() => {
    if (!mobile) {
      expandedRef.current = false;
      setExpanded(false);
      return;
    }
    const node = root.current;
    const editor = node?.querySelector<HTMLElement>('[contenteditable]');
    if (!node || !editor) return;
    const scrollport = chatDraft ? node.querySelector<HTMLElement>('[data-slot="composer-input"]') : null;
    const markScrolled = () => scrollport?.toggleAttribute('data-phone-editor-scrolled', scrollport.scrollTop > 1);
    markScrolled();
    scrollport?.addEventListener('scroll', markScrolled);
    // An IME composition (a dictated sentence is one) grows the layout as it goes: the editor stays mounted and keeps the
    // composition. Only pinyin letters not yet words hold it (`usePreeditHold`).
    const measure = () => {
      const text = !!editor.textContent.trim();
      const line = Number.parseFloat(getComputedStyle(editor).lineHeight);
      // The expanded editor itself fills the panel. Its paragraph boxes describe the actual text lines.
      const boxes = Array.from(editor.children).map((child) => child.getBoundingClientRect()).filter((box) => box.height > 0);
      const height = boxes.length ? Math.max(...boxes.map((box) => box.bottom)) - Math.min(...boxes.map((box) => box.top)) : editor.getBoundingClientRect().height;
      scrollport?.toggleAttribute('data-phone-draft-overflow', text && height > line * 4 + 1);
      setHasText(text);
      if (!holdsLayout(node, editor)) setMultiline(text && (height > line + 1 || (chatDraft && exceedsInlineChatWidth(node, editor))));
      // Count rendered lines, including soft wraps, independently of when the toolbar moves down.
      setCanExpand(text && height > line * 3 + 1);
      setAttachmentRow(text && height > line * 2 + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    const content = new MutationObserver(() => { draftUnchanged.current = false; measure(); });
    observer.observe(editor);
    if (chatDraft) observer.observe(node);
    content.observe(editor, { childList: true, subtree: true, characterData: true });
    editor.addEventListener('input', measure);
    const composed = () => queueMicrotask(measure);
    editor.addEventListener('compositionend', composed);
    return () => {
      observer.disconnect(); content.disconnect();
      scrollport?.removeEventListener('scroll', markScrolled);
      scrollport?.removeAttribute('data-phone-editor-scrolled');
      scrollport?.removeAttribute('data-phone-draft-overflow');
      editor.removeEventListener('input', measure);
      editor.removeEventListener('compositionend', composed);
    };
  // The expanded editor changes its text insets when it first gets content.
  }, [mobile, root, hasText, chatDraft]);

  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    // Release the slot only once React has put the fixed card back in flow.
    if (!mobile || !expanded) {
      node.style.removeProperty('min-height');
      return;
    }
    const viewport = window.visualViewport;
    const shell = node.closest('[data-phone-shell]');
    const measure = () => {
      const { offsetTop: top = 0, offsetLeft: left = 0, width = window.innerWidth, height = window.innerHeight } = viewport ?? {};
      let changed = false;
      for (const [key, size] of Object.entries({
        '--phone-editor-viewport-top': top,
        '--phone-editor-viewport-left': left,
        '--phone-editor-viewport-width': width,
        // A keyboard can shorten the shell, the visual viewport, or both. Use the first bottom edge.
        '--phone-editor-viewport-height': shell ? Math.min(height, shell.getBoundingClientRect().bottom - top) : height,
      })) {
        changed ||= node.style.getPropertyValue(key) !== `${size}px`;
        node.style.setProperty(key, `${size}px`);
      }
      // The animation captured pixel endpoints before the keyboard changed the viewport.
      if (changed && motion.current[0]?.playState === 'running') {
        if (expandedRef.current) stopMotion();
        else settle();
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (shell) observer.observe(shell);
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      for (const edge of ['top', 'height', 'left', 'width']) node.style.removeProperty(`--phone-editor-viewport-${edge}`);
    };
  }, [mobile, expanded, root, stopMotion, settle]);

  useLayoutEffect(() => {
    if (!mobile || !expanded || !root.current) return;
    restoreAncestors.current = releasePhoneEditorContainingBlocks(root.current);
    if (chatDraft && compact.current) motion.current = growPhoneEditor(root.current, compact.current, 'normal');
    return () => { stopMotion(); restoreAncestors.current(); };
  }, [mobile, expanded, root, chatDraft, stopMotion]);

  const collapse = useCallback(() => {
    const node = root.current;
    const wasExpanded = expandedRef.current;
    expandedRef.current = false;
    if (!node || !chatDraft || !wasExpanded) { settle(); return; }
    setFolding(true);
    // Sending clears the draft right after this call; the next frame knows the card it shrinks to.
    requestAnimationFrame(() => {
      if (expandedRef.current || !node.isConnected || !node.hasAttribute('data-phone-expanded')) return;
      stopMotion();
      // Read the card's place with the ancestors as the closed page has them: releasing their overflow drops the
      // agent conversation's sticky dock below the screen, and the card would fold down to there and jump back.
      restoreAncestors.current();
      const card = compactPhoneEditor(node);
      restoreAncestors.current = releasePhoneEditorContainingBlocks(node);
      motion.current = growPhoneEditor(node, card, 'reverse');
      motion.current[0].onfinish = settle;
    });
  }, [root, chatDraft, settle, stopMotion]);

  // Android can leave an empty paragraph or a newline after Select all → Delete.
  // Wait for the editor transaction; never rewrite a composing or dictated draft.
  useLayoutEffect(() => {
    const host = root.current;
    if (!mobile || !chatDraft || !host) return;
    let frame = 0;
    const cancel = () => cancelAnimationFrame(frame);
    const deleted = (event: InputEvent) => {
      if (event.isComposing || !(event.target instanceof HTMLElement) || !event.target.isContentEditable) return;
      if (!event.inputType?.startsWith('delete')) return;
      cancel();
      const draft = editor.current;
      frame = requestAnimationFrame(() => {
        if (!draft || draft !== editor.current || host.hasAttribute('data-voice-recording')) return;
        if (/[^\s\u200b\ufeff]/u.test(draft.getText())) return;
        if (!draft.isEmpty()) draft.clear();
        host.querySelector('[data-slot="composer-input"]')?.scrollTo(0, 0);
        if (expandedRef.current && !hasAttachments) collapse();
      });
    };
    host.addEventListener('compositionstart', cancel);
    host.addEventListener('beforeinput', deleted, true);
    host.addEventListener('input', deleted, true);
    return () => {
      cancel();
      host.removeEventListener('compositionstart', cancel);
      host.removeEventListener('beforeinput', deleted, true);
      host.removeEventListener('input', deleted, true);
    };
  }, [mobile, chatDraft, root, editor, hasAttachments, collapse]);

  const toggle = () => {
    // Only a retap can reuse both endpoints. Sending or editing may change the compact card.
    const [bar] = motion.current;
    if (draftUnchanged.current && bar?.playState === 'running') {
      expandedRef.current = !expandedRef.current;
      setFolding(!expandedRef.current);
      bar.onfinish = expandedRef.current ? null : settle;
      for (const part of motion.current) part.reverse();
      return;
    }
    if (expandedRef.current) { collapse(); return; }
    draftUnchanged.current = true;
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
  return { expanded: mobile && expanded, folding, canExpand: mobile && canExpand, multiline: mobile && multiline, attachmentRow: mobile && attachmentRow, hasText: mobile && hasText, toggle, collapse };
}
