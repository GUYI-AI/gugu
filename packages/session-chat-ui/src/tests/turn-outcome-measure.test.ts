// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatCommands } from '@session-chat/commands';
import { turnOutcomeUnitDef } from '@session-chat/components/rows/turn-outcome/turn-outcome.def';
import { ROW_H } from '@session-chat/components/engine/row-metrics';
import { createChatCaches } from '@session-chat/core/caches';
import { DEFAULT_THEME } from '@session-chat/core/theme';
import type { TurnOutcomeItem } from '@session-chat/model';
import { turnOutcomeDetailId } from '@session-chat/state/flatten';

class FixedWidthCanvas {
  getContext() {
    return { font: '', measureText: (text: string) => ({ width: text.length * 7 }) };
  }
}

function measure(
  outcome: TurnOutcomeItem['outcome'],
  options: {
    width?: number;
    expanded?: boolean;
    commands?: ChatCommands;
    prompt?: string;
    promptItemId?: string;
  } = {},
) {
  const turnId = 'turn-1';
  return turnOutcomeUnitDef.measure(
    {
      kind: 'turn-outcome',
      id: 'turn-1:outcome',
      turnId,
      outcome,
      prompt: options.prompt,
      promptItemId: options.promptItemId,
    },
    {
      width: options.width ?? 640,
      theme: DEFAULT_THEME,
      caches: createChatCaches(),
      commands: options.commands,
      isCollapsed: () => false,
      expanded: (id) => options.expanded === true && id === turnOutcomeDetailId(turnId),
    },
    { rowH: ROW_H },
  );
}

describe('turn outcome measurement', () => {
  beforeEach(() => vi.stubGlobal('OffscreenCanvas', FixedWidthCanvas));
  afterEach(() => vi.unstubAllGlobals());

  it('adds room for Continue on a narrow stopped turn and leaves interrupted turns compact', () => {
    const commands = { onContinueTurn: vi.fn() };
    const stopped = { kind: 'cancelled', reason: 'cancelled' } satisfies TurnOutcomeItem['outcome'];
    const interrupted = { kind: 'cancelled', reason: 'interrupted_for_message' } satisfies TurnOutcomeItem['outcome'];

    expect(measure(stopped, { width: 100, commands })).toBeGreaterThan(measure(stopped, { width: 100 }));
    expect(measure(interrupted, { width: 100, commands })).toBe(measure(interrupted, { width: 100 }));
    expect(measure(stopped, { commands })).toBe(measure(stopped));
    expect(commands.onContinueTurn).not.toHaveBeenCalled();
  });

  it('reserves a refusal action in place of restoring the prompt', () => {
    const outcome = { kind: 'error', guguReason: 'membership-required' } satisfies TurnOutcomeItem['outcome'];
    const describeRefusal = vi.fn<NonNullable<ChatCommands['describeRefusal']>>(() => ({
      text: 'Membership required',
      action: { label: 'View membership options', run: vi.fn() },
    }));
    const options = { width: 160, prompt: 'keep this prompt' };

    const withRefusal = measure(outcome, { ...options, commands: { describeRefusal } });
    expect(withRefusal).toBeGreaterThan(measure(outcome, options));
    expect(measure(outcome, {
      ...options,
      commands: { describeRefusal, onRestorePrompt: vi.fn() },
    })).toBe(withRefusal);
    expect(describeRefusal).toHaveBeenCalledWith('membership-required');
  });

  it('reserves retry space for the phone job unless the host vetoes it', () => {
    const outcome = {
      kind: 'error',
      phoneInterruption: { jobId: 'phone-job', retryable: true },
    } satisfies TurnOutcomeItem['outcome'];
    const onRetryPhoneSession = vi.fn(async () => true);
    const canRetryPhoneSession = vi.fn(() => false);
    const width = 120;
    const compact = measure(outcome, { width });

    expect(measure(outcome, { width, commands: { onRetryPhoneSession } })).toBeGreaterThan(compact);
    expect(measure(outcome, { width, commands: { onRetryPhoneSession, canRetryPhoneSession } })).toBe(compact);
    expect(canRetryPhoneSession).toHaveBeenCalledWith('phone-job');
    expect(onRetryPhoneSession).not.toHaveBeenCalled();
  });

  it('reserves a rewind action on a refused turn when the prompt can be reverted', () => {
    const outcome = { kind: 'done', reason: 'refusal' } satisfies TurnOutcomeItem['outcome'];
    const options = { width: 140, promptItemId: 'prompt-1' };
    const onEditMessage = vi.fn();
    const canRevertMessage = vi.fn(() => true);

    expect(measure(outcome, {
      ...options,
      commands: { onEditMessage, canRevertMessage },
    })).toBeGreaterThan(measure(outcome, options));
    expect(canRevertMessage).toHaveBeenCalledWith('prompt-1');
    expect(onEditMessage).not.toHaveBeenCalled();
  });

  it('caps the expanded raw error detail at six lines', () => {
    const outcome = {
      kind: 'error', reason: 'prompt_failed', detail: 'one\ntwo\nthree\nfour\nfive\nsix',
    } satisfies TurnOutcomeItem['outcome'];
    const expanded = measure(outcome, { expanded: true });

    expect(expanded).toBeGreaterThan(measure(outcome));
    expect(measure({ ...outcome, detail: outcome.detail + '\nseven' }, { expanded: true })).toBe(expanded);
    expect(measure({ ...outcome, detail: 'one\ntwo' }, { expanded: true })).toBeLessThan(expanded);
  });
});
