import { deepActiveElement } from '@renderer/features/sidebar/session-navigation-focus';
import { modalStore } from './modal-store';

/**
 * Shell sheets and image previews mark their own document with aria-modal. Pop-outs have a separate document.
 */
export function hasOpenModalDialog(doc: Document = document): boolean {
  return doc.querySelector('[aria-modal="true"]') !== null;
}

/** A modal owns keys only in its own window, including a task-page modal in a portal. */
export function aModalIsOpen(doc: Document = document): boolean {
  return (modalStore.isOpen && (modalStore.portalContainer?.ownerDocument ?? document) === doc) || hasOpenModalDialog(doc);
}

/**
 * Close the modal that is up the way its own Escape does (each modal already listens for it), so ⌘W over a sheet
 * closes the sheet — not the tab or the window behind it.
 */
export function dismissOpenModal(doc: Document = document): void {
  const target = deepActiveElement(doc) ?? doc.body;
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, composed: true, cancelable: true }));
}
