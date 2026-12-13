/**
 * A whole page shown as a modal (PAGE_MODAL_FRAME: Settings, Contacts, the App market) is reopened at startup with no
 * click yet. It must not land on its ✕: with no pointer interaction the browser draws the focus ring there. The frame
 * itself takes focus; the keyboard still reaches the ✕ with Tab.
 */
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { Sheet, PAGE_MODAL_FRAME } from '@/components/ui/Sheet';
import { ModalClose } from '@/components/ui/ModalClose';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';

let root: Root | undefined;
afterEach(() => { root?.unmount(); root = undefined; document.body.replaceChildren(); });

it('a page modal opened without a click focuses its frame, not the ✕', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  root.render(<Sheet onClose={() => undefined} {...PAGE_MODAL_FRAME} testId="page-modal" ariaLabel="apps">
    <ModalClose floating onClose={() => undefined} />
    <input aria-label="search" />
  </Sheet>);
  await expect.poll(() => document.querySelector('[data-testid=page-modal]')).not.toBeNull();
  const frame = page.getByTestId('page-modal').element();
  await expect.poll(() => document.activeElement).toBe(frame);
  expect(getComputedStyle(frame).outlineStyle).toBe('none');

  await userEvent.keyboard('{Tab}');
  expect(document.activeElement).toBe(page.getByTestId('page-modal-close').element());
});
