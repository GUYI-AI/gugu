import { createChatContext } from '@session-chat/chat-context';
import { createChatState } from '@session-chat/state/chat-state';
import { createChatView } from '@session-chat/chat-view';
import { until, untilStable } from '../../../../tests/support/awaitCondition';
import { describe, expect, it } from 'vitest';
import { turnProcessUnitDef } from '@session-chat/components/rows/turn-process/turn-process.def';
import { DEFAULT_THEME } from '@session-chat/core/theme';
import { turnOutputsUnitDef } from '@session-chat/components/rows/turn-outputs/turn-outputs.def';
import { fileChangeSummaryUnitDef } from '@session-chat/components/rows/file-change-summary/file-change-summary.def';
import { resourceLinkUnitDef } from '@session-chat/components/rows/resource-link/resource-link.def';
import { turnOutcomeUnitDef } from '@session-chat/components/rows/turn-outcome/turn-outcome.def';
import { toolRunUnitDef } from '@session-chat/components/rows/tool-run/tool-run.def';
import { sessionNoticeUnitDef } from '@session-chat/components/rows/boundary/session-notice.def';
import { backgroundTasksUnitDef } from '@session-chat/components/rows/background-tasks/background-tasks.def';
import { makeContractCtx, renderAndMeasureUnit } from './contract';
import { defaultChatTranslator } from '@session-chat/localization';

/** Text must fit its painted box, not merely survive in textContent/title. */
function textBounds(host: HTMLElement) {
  let hidden = 0;
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    for (const match of node.textContent.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
      for (const rect of range.getClientRects()) {
        for (let parent = node.parentElement; parent && parent !== host.parentElement; parent = parent.parentElement) {
          const box = parent.getBoundingClientRect();
          const css = getComputedStyle(parent);
          let clipped = 0;
          if (['hidden', 'clip'].includes(css.overflowX)) clipped = Math.max(clipped, rect.right - box.right, box.left - rect.left);
          if (['hidden', 'clip'].includes(css.overflowY)) clipped = Math.max(clipped, rect.bottom - box.bottom);
          hidden = Math.max(hidden, clipped);
        }
      }
    }
  }
  return { hidden };
}

/** A file card's name: the stem is cut, the suffix stays inside the card, the tooltip is `title`. */
function shortenedName(suffix: string, title: string) {
  return (host: HTMLElement) => {
    const card = host.querySelector<HTMLElement>('.gg-file-row')!;
    const name = card.querySelector('.gg-file-row-name')!;
    const stem = name.firstElementChild as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(name.lastChild!);
    const box = range.getBoundingClientRect();
    expect([name.lastChild!.textContent, card.title]).toEqual([suffix, title]);
    return {
      suffixShown: Number(box.width > 0 && box.right <= card.getBoundingClientRect().right),
      stemShortened: Number(stem.scrollWidth > stem.clientWidth),
    };
  };
}

describe('readable process rows at real split-column widths (#1036)', () => {
  it.each([false, true])('measures the same sending stage that is visible and accessible (conversation %s)', async agentConversation => {
    const agent = 'Ada Lovelace';
    const text = `Sending to ${agent} · starting engine`;
    for (const width of [198, 430]) {
      const ctx = makeContractCtx({ width, theme: { ...DEFAULT_THEME, layout: { ...DEFAULT_THEME.layout, agentConversation } } });
      const result = await renderAndMeasureUnit(turnProcessUnitDef, {
        kind: 'turn-process', id: 'delivery', turnId: 't', live: true, empty: true, placeholder: true, sending: true, starting: 'starting:engine',
      }, ctx, host => {
        const label = host.querySelector(agentConversation ? '[data-conversation-process]' : '[role="status"]');
        expect(label?.textContent).toBe(text);
        expect(label?.getAttribute('aria-label')).toBe(text);
        expect(host.textContent).toBe(text);
        return textBounds(host);
      }, { conversationAgentName: () => agent });
      expect(result.inspected.hidden).toBeLessThanOrEqual(1);
      expect(result.dom).toBe(result.computed);
      expect(result.spill).toBeLessThanOrEqual(1);
    }
  });

  it('keeps the translated process summary within its offscreen measurement without a middle-dot join', async () => {
    for (const width of [198, 430]) for (const chinese of [false, true]) for (const live of [false, true]) {
      const ctx = makeContractCtx({ width, theme: { ...DEFAULT_THEME, layout: { ...DEFAULT_THEME.layout, agentConversation: true } } });
      ctx.translate = (key, args) => key === 'metadata.separator' ? chinese ? '，' : ', ' : key === 'transcript.processSteps'
        ? chinese ? `${args?.count} 步` : `${args?.count} steps`
        : defaultChatTranslator(key, args);
      const startedAt = 1000;
      const result = await renderAndMeasureUnit(turnProcessUnitDef, {
        kind: 'turn-process', id: 'copy-summary', turnId: 't', live, steps: 9, startedAt, endedAt: startedAt + 39000,
      }, ctx, host => ({ ...textBounds(host),
        hasSummary: host.textContent?.includes(chinese ? '39s，9 步' : '39s, 9 steps') ? 1 : 0,
        hasSeparator: host.textContent?.includes('\u00b7') ? 1 : 0,
      }), { conversationClock: () => startedAt + 39000 });
      expect(result.inspected.hasSummary).toBe(1);
      expect(result.inspected.hasSeparator).toBe(0);
      expect(result.inspected.hidden).toBeLessThanOrEqual(1);
      expect(result.dom).toBe(result.computed);
      expect(result.spill).toBeLessThanOrEqual(1);
    }
  });

  for (const width of [198, 430, 724]) {
    it(`shows the complete process summary at ${width}px`, async () => {
      const result = await renderAndMeasureUnit(toolRunUnitDef, {
        kind: 'tool-run', id: 'summary', turnId: 't', stepCount: 8,
        label: '1 thought · 3 files read · 3 commands · 1 MCP tool',
      }, makeContractCtx({ width }), textBounds);
      expect(result.inspected.hidden).toBeLessThanOrEqual(1);
      expect(result.dom).toBe(result.computed);
      expect(result.spill).toBeLessThanOrEqual(1);
    });
  }

  for (const width of [198, 430, 724]) {
    it(`shows the running head and attached background at ${width}px`, async () => {
      const ctx = makeContractCtx({ width, theme: { ...DEFAULT_THEME, layout: { ...DEFAULT_THEME.layout, agentConversation: true } } });
      ctx.background = { ownerId: 'running', commands: [{ id: 'c', launchToolCallId: 'c', taskId: 'bg', name: 'sleep 150' }], subagents: [], expanded: false };
      const result = await renderAndMeasureUnit(turnProcessUnitDef, {
        kind: 'turn-process', id: 'running', turnId: 't', live: true, steps: 7, startedAt: Date.now() - 39000,
      }, ctx, host => ({ ...textBounds(host),
        head: textBounds(host.querySelector<HTMLElement>('[data-conversation-process]')!).hidden,
        chevron: host.querySelector<HTMLElement>('[data-slot="background-tasks-pill"]')!.lastElementChild!.getBoundingClientRect().width,
        past: host.querySelector<HTMLElement>('[data-slot="background-tasks-pill"]')!.lastElementChild!.getBoundingClientRect().right - host.getBoundingClientRect().right,
      }));
      // The line never wraps (#6670): at 198px the background words are cut, but their chevron stays there to be pressed.
      expect(result.inspected.head).toBeLessThanOrEqual(1);
      expect(result.inspected.chevron).toBeGreaterThan(0);
      expect(result.inspected.past).toBeLessThanOrEqual(1);
      if (width > 198) expect(result.inspected.hidden).toBeLessThanOrEqual(1);
      expect(result.dom).toBe(result.computed);
      expect(result.spill).toBeLessThanOrEqual(1);
    });
  }

  it('wraps a notification that has no full-text disclosure', async () => {
    const result = await renderAndMeasureUnit(sessionNoticeUnitDef, {
      kind: 'session-notice', id: 'notice', seq: 1, code: 'provider-notice',
      title: 'The selected runtime is unavailable and this task is using the confirmed replacement runtime.', detail: '',
    }, makeContractCtx({ width: 198 }), textBounds);
    expect(result.inspected.hidden).toBeLessThanOrEqual(1);
    expect(result.dom).toBe(result.computed);
  });

  // owner 2026-11-12 改了这一条:长后台命令收着时只一行、省略号收尾(「不渐进披露吗,这样也太长了」);
  // 「字不能只活在 title 里」照旧成立 —— 收着的那一行必须是能就地点开的开关,点开后一个字都不裁、高度照量。
  it('folds a long background command to one line that opens in place to the whole command', async () => {
    const name = "sleep 150; printf '%s\\n' 'T1036-BACKGROUND-WITH-A-LONG-OBSERVABLE-COMMAND-END'";
    const data = (open: boolean) => ({
      kind: 'background-tasks' as const, id: 'background', expanded: true,
      commands: [{ id: 'c', launchToolCallId: 'c', taskId: 'task', name, ...(open ? { open: true } : {}) }],
      subagents: [],
    });
    const folded = await renderAndMeasureUnit(backgroundTasksUnitDef, data(false), makeContractCtx({ width: 198 }), (host) => {
      const toggle = host.querySelector<HTMLElement>('[data-slot="background-task-toggle"]');
      return { toggles: toggle?.getAttribute('aria-expanded') === 'false' ? 1 : 0, lines: toggle ? Math.round(toggle.offsetHeight / 20) : 0 };
    });
    expect(folded.inspected).toEqual({ toggles: 1, lines: 1 });
    expect(folded.dom).toBe(folded.computed);

    const open = await renderAndMeasureUnit(backgroundTasksUnitDef, data(true), makeContractCtx({ width: 198 }), textBounds);
    expect(open.inspected.hidden).toBeLessThanOrEqual(1);
    expect(open.dom).toBe(open.computed);
    expect(open.spill).toBeLessThanOrEqual(1);
  });

  // File cards are one fixed row: a long name shortens before its suffix, the tooltip has what does not fit.
  it('keeps the suffix of a shortened output name and says why it cannot be opened', async () => {
    const reason = 'This file can only be opened on its original computer.';
    const result = await renderAndMeasureUnit(turnOutputsUnitDef, {
      kind: 'turn-outputs', active: false, id: 'out', turnId: 't',
      outputs: [{ kind: 'opened', id: 'report', output: { kind: 'file', path: '/workspace/a-report-with-a-name-too-long-for-one-line.html' } }],
    }, makeContractCtx({ width: 198 }), shortenedName('.html', reason), { outputUnavailable: () => reason });
    expect(result.inspected).toEqual({ suffixShown: 1, stemShortened: 1 });
    expect(result.dom).toBe(result.computed);
  });

  it('keeps the suffix of a shortened changed file and its whole path in the tooltip, without a file-opening callback', async () => {
    const path = '/workspace/complete-file-path-that-must-remain-readable.ts';
    const result = await renderAndMeasureUnit(fileChangeSummaryUnitDef, {
      kind: 'file-change-summary', id: 'files', turnId: 't', adds: 2, dels: 1,
      files: [{ path, adds: 2, dels: 1, diffs: [] }],
    }, makeContractCtx({ width: 198 }), shortenedName('.ts', path));
    expect(result.inspected).toEqual({ suffixShown: 1, stemShortened: 1 });
    expect(result.dom).toBe(result.computed);
  });

  it('wraps an opaque resource title and URI with no click target', async () => {
    const result = await renderAndMeasureUnit(resourceLinkUnitDef, {
      kind: 'resource-link', id: 'resource', uri: 'custom://complete-resource-path-that-cannot-be-opened',
      name: 'Complete resource title without a disclosure', target: { kind: 'opaque' },
    }, makeContractCtx({ width: 198 }), textBounds);
    expect(result.inspected.hidden).toBeLessThanOrEqual(1);
    expect(result.dom).toBe(result.computed);
  });

  it('wraps an outcome reason even when no provider-detail disclosure exists', async () => {
    const result = await renderAndMeasureUnit(turnOutcomeUnitDef, {
      kind: 'turn-outcome', id: 'outcome', turnId: 't', outcome: { kind: 'error', reason: 'prompt_failed' },
    }, makeContractCtx({ width: 198 }), textBounds);
    expect(result.inspected.hidden).toBeLessThanOrEqual(1);
    expect(result.dom).toBe(result.computed);
  });
});


it('keeps a jumped-to reply readable below a long question in any column', async () => {
  const context = createChatContext({ locale: () => 'en-US' });
  context.setLayout({ preset: 'double', userGutter: 32, agentConversation: true });
  const state = createChatState(context);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:0;left:0;width:748px;height:850px';
  document.body.append(host);
  const view = createChatView({ context, state, parent: host, stickToBottom: false });
  try {
    state.transcript.history.seed([{ id: 'pin', seq: 0, initiator: 'user', outcome: { kind: 'done' }, items: [
      { kind: 'message', id: 'question', seq: 0, role: 'user', text: 'Read the three local files and run the verified local commands. '.repeat(10) },
      { kind: 'message', id: 'answer', seq: 1, role: 'assistant', text: 'FIRST-REPLY-LINE\n\n' + 'The reply stays readable below the question.\n\n'.repeat(20) },
    ] }]);
    const scroll = () => host.querySelector<HTMLElement>('[data-chat-scroll]')!;
    for (const width of ['748px', '222px']) {
      host.style.width = width;
      view.scrollToItem('answer', { align: 'start' });
      await until('the answer is rendered', () => !!host.querySelector('[data-agent-conversation-message="answer"]'));
      await untilStable(`reply geometry at ${width}`, () => [scroll().scrollTop, scroll().scrollHeight]);
      const reply = host.querySelector<HTMLElement>('[data-agent-conversation-message="answer"]')!;
      const line = reply.querySelector<HTMLElement>('p')!.getBoundingClientRect();
      expect(line.top, `the first reply line is on screen at ${width}`).toBeGreaterThanOrEqual(scroll().getBoundingClientRect().top);
      expect(reply.contains(document.elementFromPoint(line.left + 8, line.top + 8))).toBe(true);
    }
  } finally { view.dispose(); state.dispose(); context.dispose(); host.remove(); }
});
