// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { CommandsContext } from '@session-chat/components/contexts/CommandsContext';
import type { ChatCommands } from '@session-chat/commands';
import { turnOutcomeUnitDef } from '@session-chat/components/rows/turn-outcome/turn-outcome.def';
import { ROW_H } from '@session-chat/components/engine/row-metrics';
import { STOPPED_LINE_H } from '@session-chat/components/rows/turn-outcome/turn-outcome.css';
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

  it('a stopped turn is one line, 「你已停止」, whatever the width or the commands (spec agent-dm-rendering §二, #224)', () => {
    const stopped = { kind: 'cancelled', reason: 'cancelled' } satisfies TurnOutcomeItem['outcome'];
    const commands = { onRestorePrompt: vi.fn() };
    expect(measure(stopped)).toBe(STOPPED_LINE_H);
    expect(measure(stopped, { width: 100, commands })).toBe(STOPPED_LINE_H);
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
    expect(describeRefusal).toHaveBeenCalledWith('membership-required', undefined);
  });

  it('a key the provider refused says the provider\'s words, with the way to the key', () => {
    const said = 'Incorrect API key provided: sk-<redacted>.';
    const commands: ChatCommands = { describeRefusal: () => ({ text: 'Model key error', action: { label: 'Model settings', run: vi.fn() } }) };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => CommandsContext.Provider({
      value: () => commands,
      get children() {
        return turnOutcomeUnitDef.Render({
          data: { kind: 'turn-outcome', id: 'turn-1:outcome', turnId: 'turn-1', outcome: { kind: 'error', reason: 'prompt_failed', guguReason: 'key-rejected', said, detail: `${said}\ncode=-32603` } },
          vars: { rowH: ROW_H },
          ctx: { viewState: { isCollapsed: () => false }, measureCtx: () => ({
            width: 480, theme: DEFAULT_THEME, caches: createChatCaches(), commands, isCollapsed: () => false, expanded: () => false,
          }) },
        });
      },
    }), host);
    try {
      expect(host.querySelector('[data-slot="turn-outcome-reason"]')?.textContent).toBe(said);
      expect(host.querySelector('[data-slot="turn-outcome-refusal-action"]')?.textContent).toBe('Model settings');
    } finally {
      dispose();
      host.remove();
    }
  });

  it.each(['key-missing', 'key-rejected'] as const)('renders and measures the original draft recovery for %s', (guguReason) => {
    const item: TurnOutcomeItem = {
      kind: 'turn-outcome', id: 'turn-1:outcome', turnId: 'turn-1',
      outcome: { kind: 'error', reason: 'prompt_failed', guguReason },
      prompt: 'Keep this draft',
    };
    const runSettings = vi.fn(), restore = vi.fn();
    const describeRefusal = () => ({
      text: 'Model key error', action: { label: 'Model settings', run: runSettings },
    });
    const commands: ChatCommands = { describeRefusal, onRestorePrompt: restore };
    const options = { width: 160, prompt: item.prompt };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const dispose = render(() => CommandsContext.Provider({
      value: () => commands,
      get children() {
        return turnOutcomeUnitDef.Render({
          data: item, vars: { rowH: ROW_H },
          ctx: { viewState: { isCollapsed: () => false }, measureCtx: () => ({
            width: 160, theme: DEFAULT_THEME, caches: createChatCaches(), commands,
            isCollapsed: () => false, expanded: () => false,
          }) },
        });
      },
    }), host);
    try {
      const settings = host.querySelector<HTMLButtonElement>('[data-slot="turn-outcome-refusal-action"]');
      expect(settings?.textContent).toBe('Model settings');
      expect(host.querySelector('[data-slot="turn-outcome-reason"]')?.textContent).toBe('Model key error');
      settings?.click();
      expect(runSettings).toHaveBeenCalledOnce();
      const recovery = host.querySelector<HTMLButtonElement>('[data-slot="turn-outcome-action"]');
      const withoutRestore = measure(item.outcome, { ...options, commands: { describeRefusal } });
      const withRestore = measure(item.outcome, { ...options, commands });
      if (guguReason === 'key-missing') {
        expect(recovery).not.toBeNull();
        expect(withRestore).toBeGreaterThan(withoutRestore);
        recovery?.click();
        expect(restore).toHaveBeenCalledExactlyOnceWith({
          itemId: item.id, text: item.prompt, source: 'turn-outcome',
        });
        expect(runSettings).toHaveBeenCalledOnce();
      } else {
        expect(recovery).toBeNull();
        expect(withRestore).toBe(withoutRestore);
        expect(restore).not.toHaveBeenCalled();
      }
    } finally {
      dispose();
      host.remove();
    }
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
