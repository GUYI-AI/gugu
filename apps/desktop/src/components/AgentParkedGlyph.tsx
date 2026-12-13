/**
 * The background-running marker (base status `working`, detail `parked`): the product's running glyph held still
 * (running-glyph.css, `gg-running-glyph--still`), in the same ink. Turning says it is working; held still, that it
 * is running out of sight. Every surface that draws this state uses it: the avatar corner, the session page row, the
 * contact row and detail, and the agent settings header. The glyph takes the surrounding text size.
 */
export function AgentParkedGlyph({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" data-agent-status-glyph="parked" className={`gg-running-glyph gg-running-glyph--still ${className ?? ''}`.trim()}>
      <span className="gg-running-glyph__strip" />
    </span>
  )
}
