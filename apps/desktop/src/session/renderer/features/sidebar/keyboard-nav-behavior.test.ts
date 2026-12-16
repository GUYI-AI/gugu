import { describe, expect, it } from 'vitest';
import { COMMANDS, type CommandId } from '@shared/commands';
import { INTENTIONALLY_SHARED_CHORDS, resolveDefaultHotkey } from '@shared/shortcuts';
// Chords that depend on real focus, overrides and IME are exercised through KeyboardDispatcher in
// session-keyboard-nav-listener.characterization.test.tsx.
describe('factory bindings', () => {
  it.each(['mac', 'other'] as const)('keeps rename, pin and archive on the platform modifier (%s)', platform => {
    const modifier = platform === 'mac' ? 'Control' : 'Alt';
    expect(resolveDefaultHotkey(COMMANDS['session.rename'], platform)).toBe(modifier + '+R');
    expect(resolveDefaultHotkey(COMMANDS['session.pinHighlighted'], platform)).toBe(modifier + '+P');
    expect(resolveDefaultHotkey(COMMANDS['session.archiveHighlighted'], platform)).toBe(modifier + '+X');
  });

  it.each(['mac', 'other'] as const)('N21 no two factory defaults share a chord on %s unless registered as shared', (platform) => {
    const byChord = new Map<string, CommandId[]>();
    for (const id of Object.keys(COMMANDS) as CommandId[]) {
      const chord = resolveDefaultHotkey(COMMANDS[id], platform);
      if (chord) byChord.set(chord, [...(byChord.get(chord) ?? []), id]);
    }
    const shared = (a: CommandId, b: CommandId) => INTENTIONALLY_SHARED_CHORDS.some(({ keys }) => keys.includes(a) && keys.includes(b));
    for (const [chord, ids] of byChord) {
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        expect(shared(ids[i]!, ids[j]!), `${chord}: ${ids[i]} vs ${ids[j]}`).toBe(true);
      }
    }
  });
});
