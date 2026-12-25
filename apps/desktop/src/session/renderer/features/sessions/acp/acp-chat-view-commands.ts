/** A text field the user is typing in: its arrows are the caret's, not the transcript's. */
export function isEditableElement(element: Element | null): boolean {
  return !!element?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]');
}
