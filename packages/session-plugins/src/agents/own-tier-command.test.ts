import { describe, expect, it } from 'vitest';
import { createAgentPluginRegistry } from './registry';

// Older sessions of agents with no tiers still record `own`: their terminal command takes no permission flag.
describe('terminal command of a stored own session', () => {
  it.each([
    ['amp', []], ['cline', []], ['commandcode', ['--trust', '--skip-onboarding']], ['continue', ['--exclude', 'AskQuestion']], ['devin', []],
    ['grok', ['--no-ask-user']], ['mistral', ['--disabled-tools', 'ask_user_question']], ['qoder', ['--disallowed-tools=AskUserQuestion']], ['zero', []],
  ] as const)('%s', (id, args) => {
    const prompt = createAgentPluginRegistry().get(id)!.behavior.prompt!;
    expect(prompt.buildCommand({ permissionMode: 'own', model: '', cli: '/fixture/cli' }).args).toEqual(args);
  });
});
