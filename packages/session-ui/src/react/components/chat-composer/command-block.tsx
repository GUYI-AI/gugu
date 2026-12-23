import * as React from 'react';
import { ChevronRight } from '../../../icons';
import { useMessages } from '../../localization/message-provider';

// An option and its value wrap as one word; only a piece wider than the card breaks inside itself.
const PIECES = /--?[^\s-]\S*(?:[ \t]+(?![-|&;><])\S+)?|\S+|\s+/g;

/** A command on an ask card: three lines, the rest on request. The button shows only when something is cut off. */
export function CommandBlock({ text, slot }: { text: string; slot?: string }) {
  const { translate } = useMessages();
  const codeRef = React.useRef<HTMLElement>(null);
  const [open, setOpen] = React.useState(false);
  const [cut, setCut] = React.useState(false);

  React.useEffect(() => { setOpen(false); }, [text]);
  React.useLayoutEffect(() => {
    const code = codeRef.current;
    if (!code || open || typeof ResizeObserver === 'undefined') return;
    const fit = () => setCut(code.scrollHeight > code.clientHeight + 1);
    const observer = new ResizeObserver(fit);
    observer.observe(code);
    fit();
    return () => observer.disconnect();
  }, [text, open]);

  return (
    <div className="gg-ask-code" data-slot={slot} data-open={open || undefined}>
      <code ref={codeRef}>{(text.match(PIECES) ?? []).map((piece, index) => (piece.trim() ? <span key={index}>{piece}</span> : piece))}</code>
      <button type="button" className="gg-ask-more" hidden={!cut && !open} aria-expanded={open} onClick={() => setOpen(!open)}>
        {translate(open ? 'composer.approvalShowLess' : 'composer.approvalShowAll')}<ChevronRight aria-hidden />
      </button>
    </div>
  );
}
