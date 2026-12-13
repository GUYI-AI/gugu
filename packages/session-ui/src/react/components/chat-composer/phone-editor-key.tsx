import { useState, type ReactNode } from 'react';

/** The signed expand key fades out where it stood once the draft is back on one line. The leaving copy takes no press. */
export function PhoneEditorKey({ leaving, children }: { leaving: ReactNode; children: ReactNode }) {
  const shown = Boolean(children);
  const [was, setWas] = useState(shown);
  const [leaves, setLeaves] = useState(false);
  if (was !== shown) {
    setWas(shown);
    setLeaves(!shown);
  }
  return <>{children}{leaves && <span data-phone-editor-key-leaving="" aria-hidden="true" onAnimationEnd={() => setLeaves(false)}>{leaving}</span>}</>;
}
