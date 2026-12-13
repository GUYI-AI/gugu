// Every renderer entry installs focus-modality (renderer-entry-root.ts); component tests mount without an entry, so the
// browser project installs it here. Without it no keyboard focus marks a reveal scope (`data-kbd-focus-within`), and
// every hover-revealed control reads as hidden under Tab.
import '../../apps/desktop/src/lib/focus-modality'
