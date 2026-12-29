/** Text handling shared by the two renderers of the ask card (`ask-card.css`). */

// An option and its value wrap as one word; only a piece wider than the card breaks inside itself.
const COMMAND_PIECES = /--?[^\s-]\S*(?:[ \t]+(?![-|&;><])\S+)?|\S+|\s+/g;

/** A command cut where it may wrap. */
export function commandPieces(command: string): string[] {
  return command.match(COMMAND_PIECES) ?? [];
}

/** Paths cut where they may wrap: after a slash, and between paths. */
export function pathPieces(paths: string): string[] {
  return paths.match(/\s+|[^\s/]*\/|[^\s/]+/g) ?? [];
}
