/**
 * @@@shared-beat - the loops that step on the shared beat, by animation name; their keyframes are beside this file
 * (running-glyph.css). A loop joins the beat by being named here: the document's `animationstart` listener
 * (animation-visibility.ts) looks only at the name, so a reply's one-off fades cost it nothing.
 */
export const SHARED_BEAT_ANIMATIONS: ReadonlySet<string> = new Set(['gg-running-glyph'])
