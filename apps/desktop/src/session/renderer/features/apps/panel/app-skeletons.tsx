const WIDTHS = ['is-w2', 'is-w1', 'is-w3', 'is-w2', 'is-w3', 'is-w1'];

export function ShelfSkeleton({ label, more = false }: { label: string; more?: boolean }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className="mk-market-list">
      {(more ? WIDTHS.slice(0, 2) : WIDTHS).map((width, i) => (
        <div key={i} className="mk-market-open" aria-hidden>
          <span className="xp-skel xp-skel-glyph" />
          <span className="mk-market-copy">
            <span className={`xp-skel xp-skel-line ${width}`} />
            <span className="xp-skel xp-skel-line is-w4 is-dim" />
          </span>
        </div>
      ))}
    </div>
  );
}
