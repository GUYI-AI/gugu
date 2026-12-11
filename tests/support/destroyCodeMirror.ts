import { EditorView } from '@codemirror/view'

export function destroyCodeMirror(root: ParentNode): void {
  // Removing a fixture's DOM does not stop its editors' scheduled work.
  for (const dom of root.querySelectorAll<HTMLElement>('.cm-editor')) EditorView.findFromDOM(dom)?.destroy()
}
