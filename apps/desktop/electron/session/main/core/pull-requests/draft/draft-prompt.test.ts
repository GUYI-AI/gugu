import { describe, expect, it } from 'vitest';
import { buildDraftPrompt, parseDraftAnswer } from './draft-prompt';

const changes = { commits: '### add x', files: 'x | 1 +', diff: '+x', template: null, cut: [] };

describe('parseDraftAnswer', () => {
  it('reads the object out of a fenced answer', () => {
    expect(parseDraftAnswer('Here:\n```json\n{"title":" Add x ","body":"## Problem\\n{y}"}\n```'))
      .toEqual({ title: 'Add x', body: '## Problem\n{y}' });
  });

  it.each(['no json', '{"body":"b"}', '{"title":"","body":"b"}', '{"title":"t"}', '{"title":'])('refuses %s', (answer) => {
    expect(parseDraftAnswer(answer)).toBeNull();
  });
});

describe('buildDraftPrompt', () => {
  it('asks for the repository template when there is one, and says what was cut', () => {
    const prompt = buildDraftPrompt({ ...changes, template: '## Why', cut: ['diff'] });
    expect(prompt).toContain('<template>\n## Why\n</template>');
    expect(prompt).toContain('cut off (diff)');
    expect(prompt).not.toContain('## Solution');
  });

  it('otherwise asks for Problem and Solution', () => {
    expect(buildDraftPrompt(changes)).toContain('"## Solution"');
    expect(buildDraftPrompt(changes)).not.toContain('cut off');
  });
});
