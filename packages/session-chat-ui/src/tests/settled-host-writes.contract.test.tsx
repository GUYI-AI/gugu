/** @jsxImportSource solid-js */
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createRoot, createEffect } from 'solid-js';
import { AcpTranscriptParser, decodeSessionUpdate, type TerminalState } from '@gugu/session-core/acp';
import { createChatContext } from '../chat-context';
import { createChatView } from '../chat-view';
import { createChatState } from '../state/chat-state';
import { defaultChatTranslator } from '../localization';
import type { ChatItem, TranscriptTurn } from '../model';
import { zhCNMessages } from '../../../../apps/desktop/src/session/renderer/localization/messages';
import { until, untilStable } from '../../../../tests/support/awaitCondition';

type Kind = 'actor' | 'group' | 'language' | 'terminal' | 'subagent' | 'finished-subagent' | 'plan';
type Level = 0 | 1 | 2 | 3;
const agent = 'ab000000-0000-4000-8000-000000000031';
const chat = 'host-facts-group';
const tools = ['command', 'plan-call', 'child-call'];
const cleanup: (() => void)[] = [];
const fixedAt = Date.UTC(2025, 0, 10, 12);
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });
const kindList: Kind[] = ['actor', 'group', 'language', 'terminal', 'subagent', 'finished-subagent', 'plan'];
const msg = (id: string, role: 'user' | 'assistant', text: string, seq = 0) =>
  ({ kind: 'message', id, role, text, seq }) as const;
const turn = (id: string, seq: number, items: ChatItem[]): TranscriptTurn =>
  ({ id, seq, initiator: 'user', endedAt: fixedAt, outcome: { kind: 'done' }, items: items as TranscriptTurn['items'] });

function fixture(kind: Kind): TranscriptTurn[] {
  const delivery = msg('receipt', 'user',
    '<gugu_delivery route="chat" from="Default Agent" from_id="user:'+agent+'" from_type="agent" chat="'+chat
    +'" chat_kind="dm" msg="msg:ab000000-2222-4222-8222-000000000032"><![CDATA[Host-facts delivery. '
    + 'A short, authenticated incoming message.]]></gugu_delivery>');
  const terminal = { kind: 'execute-tool-call', id: 'command', seq: 1, toolCallId: 'command', title: 'Find fixture facts',
    command: 'printf "fixture output"', terminalId: 'test-terminal', parentToolCallId: null, status: 'done' } as const;
  const plan = { kind: 'create-plan-tool-call', id: 'plan-call', seq: 1, toolCallId: 'plan-call',
    title: 'Update fixture checklist', planId: 'host-plan', status: 'done', parentToolCallId: null } as const;
  const child = { kind: 'spawn-subagent-tool-call', id: 'child-call', seq: 1, toolCallId: 'child-call',
    title: 'Delegated check', name: 'Detached helper', agentId: 'helper-test', status: 'done', background: true,
    agentStatus: kind === 'finished-subagent' ? 'completed' : 'running', outputText: 'Recorded child result',
    parentToolCallId: null } as const;
  const send = { kind: 'mcp-tool-call', id: 'send', seq: 1, toolCallId: 'send', title: 'Send', server: 'gugu', tool: 'message_send',
    status: 'done', rawInput: JSON.stringify({ chat_id: chat, text: 'Reply out to the group' }),
    outputText: 'sent (id=msg:ab000000-1111-4111-8111-000000000034)' } as const;
  const selected = (kind === 'group' ? send : kind === 'subagent' || kind === 'finished-subagent' ? child
    : kind === 'plan' ? plan : terminal) as unknown as ChatItem;
  const filler = (start: number, n: number) => Array.from({ length: n }, (_, k) => {
    const i = start + k;
    return turn('filler-'+i, i, [msg('f'+i,'user','Scroll filler '+i), msg('r'+i,'assistant','Layout anchor reply '+i,1)]);
  });
  return [...filler(0,38),
    turn('anchor',38,[msg('anchor-line','user','Host facts anchor'),msg('anchor-answer','assistant','Fixed anchor reply',1)]),
    turn('subject',39,kind === 'actor' ? [delivery] : [msg('subject-user','user','Subject question'), selected, msg('subject-reply','assistant','Fixed subject reply',2)]),
    turn('after',40,[msg('after','user','Position witness below changed rows'),msg('after-reply','assistant','Next row stays in order',1)]),
    ...filler(41,56)];
}
function emitter() {
  const listeners = new Set<() => void>();
  return { subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    emit: () => { for (const fn of listeners) fn(); } };
}
const actorName = (level: Level) => level === 0 ? null : level === 1 ? 'Verified Agent One'
  : 'Renamed Agent Two with a long descriptive display name';
const groupName = (level: Level) => level === 0 ? null : level === 1 ? 'Known Group One'
  : 'Renamed Group Two with a deliberately long name for wrapping and alignment';
const localeName = (level: Level) => level === 1 ? 'zh-CN' : 'en-US';

function mount(kind: Kind, turns: TranscriptTurn[], initial: Level, column: number) {
  let level = initial;
  const actorChanges = emitter(), chatChanges = emitter(), translatorChanges = emitter();
  const context = createChatContext({
    layout: { preset: kind==='actor'||kind==='group'||kind==='language'?'double':'single', agentConversation: kind==='actor'||kind==='group'||kind==='language', userGutter: 0 },
    locale: () => kind === 'language' ? localeName(level) : 'en-US',
    actor: address => address === agent || address === 'user:'+agent
      ? { id: 'user:'+agent, type: 'agent', name: actorName(kind === 'actor' ? level : 1) ?? '' } : null,
    subscribeActors: actorChanges.subscribe,
    chatName: id => id === chat ? groupName(kind === 'group' ? level : 1) : null,
    chatKind: id => id === chat ? 'group' : null,
    subscribeChatNames: chatChanges.subscribe,
    translator: (key, values = {}) => {
      if (kind !== 'language' || localeName(level) !== 'zh-CN') return defaultChatTranslator(key, values);
      const template = (zhCNMessages as Readonly<Record<string, string>>)[key];
      return template ? template.replace(/{([a-zA-Z][a-zA-Z0-9]*)}/g, (match,k: string) => String(values[k] ?? match))
        : defaultChatTranslator(key, values);
    },
    subscribeTranslator: translatorChanges.subscribe,
  });
  let observedActor: string | undefined;
  const stopActor = createRoot(dispose => { createEffect(() => { observedActor=context.actor('user:'+agent)?.name; }); return dispose; });
  const state = createChatState(context);
  const apply = () => {
    const lines = level === 0 ? '' : level === 1 ? 'Terminal first arrival' : ('Terminal expanded output line\n').repeat(23)+'Terminal final marker';
    if (kind === 'terminal') {
      const terminal: TerminalState = { terminalId: 'test-terminal', owner: 'agent', canKill: false, args: [], cwd: '/fixture',
        command: 'printf', output: lines, truncated: false, exitStatus: { exitCode: 0, signal: null } };
      state.session.setTerminals(level === 0 ? [] : [terminal]);
    }
    if (kind === 'plan') {
      const parser = new AcpTranscriptParser({ sessionId: 'host-check' });
      const status = level === 0 ? 'pending' : level === 1 ? 'in_progress' : 'completed';
      const content = level === 0 ? 'Plan initial task' : level === 1 ? 'Plan working task'
        : 'Plan final task '+ 'long verified plan detail '.repeat(16);
      parser.pushEvent(decodeSessionUpdate({ sessionUpdate: 'plan_update', plan: {
        type: 'items', planId: 'host-plan', entries: [{ content, status, priority: 'high' }] } }), fixedAt);
      state.session.setPlan(parser.plan);
    }
    if (kind === 'subagent' || kind === 'finished-subagent') {
      const output = level === 0 ? undefined : level === 1 ? 'Child latest snapshot' :
        'Child final snapshot '+ 'a representative long child response '.repeat(16);
      state.session.setBackgroundTasks({ commands: [], subagents: level === 0 || level === 3 ? [] : [{ id: 'child-run', launchToolCallId: 'child-call',
        name: 'Host child', completedSteps: level, elapsedMs: 200, calls: [], output, canCancel: level !== 2 }] });
    }
  };
  apply();
  state.transcript.history.seed(turns);
  const committed = state.transcript.state.committedTurns;
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;top:0;left:'+column+'px;width:465px;height:690px';
  const view = createChatView({ context, state, parent: host });
  const dispose = () => { view.dispose(); state.dispose(); stopActor(); context.dispose(); host.remove(); };
  cleanup.push(dispose);
  return { host, context, view, state, committed, dispose, observedActor:()=>observedActor, publish(next: Level) {
    level = next;
    if (kind === 'actor') actorChanges.emit();
    if (kind === 'group') chatChanges.emit();
    if (kind === 'language') translatorChanges.emit();
    apply();
  }};
}
type Arm = ReturnType<typeof mount>;
const find = (arm: Arm,id: string) => arm.host.querySelector<HTMLElement>('[data-item-id="'+id+'"]');
const scroller = (arm: Arm) => arm.host.querySelector<HTMLElement>('[data-chat-scroll]')!;
function read(arm: Arm) {
  const anchor = find(arm,'anchor-line');
  if (!anchor) return null;
  const sc = scroller(arm).getBoundingClientRect(), a = anchor.getBoundingClientRect().top;
  const to64 = (x: number) => Math.round(x*64)/64;
  const rows = [...arm.host.querySelectorAll<HTMLElement>('[data-chat-rows] > [data-index]')]
    .map(e => ({ e, rect:e.getBoundingClientRect() }))
    .filter(({ rect }) => rect.bottom > sc.top+0.1 && rect.top < sc.bottom-0.1)
    .map(({ e, rect }) => ({ index: e.dataset.index, y:to64(rect.top-a), h:to64(rect.height),
      text:e.innerText.trim(), planProgress:[...e.querySelectorAll('[data-slot="agent-plan-progress"]')].map(x=>x.getAttribute('aria-valuenow')),
      planStatus:[...e.querySelectorAll('[aria-label="pending"],[aria-label="in progress"],[aria-label="completed"]')].map(x=>x.getAttribute('aria-label')),
      controls:[...e.querySelectorAll('[aria-expanded]')].map(b=>b.getAttribute('aria-expanded')) }));
  const witnesses = ['anchor-answer', 'after'].map(id => {
    const rect = find(arm, id)?.getBoundingClientRect();
    return rect && { id, y: to64(rect.top-a), h: to64(rect.height), visible: rect.bottom > sc.top && rect.top < sc.bottom };
  });
  return { rows, anchor: to64(a-sc.top), witnesses };
}
async function position(arm: Arm, expanded: boolean) {
  arm.view.scrollToItem('anchor-line',{align:'start',offset:0,behavior:'instant'});
  await until('anchor visible', () => !!find(arm,'anchor-line'));
  for (const key of ['subject:process', ...tools.flatMap(t=>[t,'subject:run:'+t])]) arm.state.viewState.setCollapsed(key, expanded);
  // The normal fold model is the same path the control calls; only prepare the state, never edit the DOM.
  for (let layer=0;layer<3;layer++) {
    for (const el of arm.host.querySelectorAll<HTMLElement>('[data-collapse-id]')) {
      if (el.dataset.collapseId) arm.state.viewState.setCollapsed(el.dataset.collapseId, expanded);
    }
    await new Promise(requestAnimationFrame);
  }
  arm.view.scrollToItem('anchor-line',{align:'start',offset:0,behavior:'instant'});
  await untilStable('visible native rows settle', () => read(arm));
  return read(arm);
}
function compare(a: ReturnType<typeof read>, b: ReturnType<typeof read>) {
  if(!a || !b)return { text:false, geometry:false, raw:[a,b] };
  const same = (x: unknown,y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const text=same(a.rows.map(r=>[r.index,r.text,r.controls,r.planProgress,r.planStatus]),b.rows.map(r=>[r.index,r.text,r.controls,r.planProgress,r.planStatus]));
  const sameRows=a.rows.length===b.rows.length && a.rows.every((row,i)=>row.index===b.rows[i].index);
  const sameWitnesses=a.witnesses.every((w,i)=>w?.visible && b.witnesses[i]?.visible);
  const maxPx=sameRows && sameWitnesses ? Math.max(
    Math.abs(a.anchor-b.anchor),
    ...a.rows.flatMap((row,i)=>[Math.abs(row.h-b.rows[i].h), Math.abs(row.y-b.rows[i].y)]),
    ...a.witnesses.flatMap((w,i)=>w && b.witnesses[i] ? [
      Math.abs(w.h-b.witnesses[i]!.h), Math.abs(w.y-b.witnesses[i]!.y)] : []),
  ) : null;
  // At DPR 1 these boxes must agree to one rendered pixel; report the actual difference as well.
  const geometry=maxPx!==null && maxPx<=1;
  return { text,geometry,maxPx };
}
function expectVisibleHostValue(kind: Kind, expanded: boolean, level: Level, reference: NonNullable<ReturnType<typeof read>>) {
  const visibleText = reference.rows.map(row => row.text.replace(/\s+/g, ' ')).join(' | ');
  switch (kind) {
    case 'actor': {
      expect.soft(visibleText).toContain('Received 1 · Sent 0 · 1 space');
      // The receipt's expanded body preserves the author stored in the delivery envelope.
      if (expanded) expect.soft(visibleText).toContain('Default Agent');
      break;
    }
    case 'group':
      expect.soft(visibleText).toContain('Received 0 · Sent 1 · 1 space');
      if (expanded) expect.soft(visibleText).toContain(groupName(level));
      break;
    case 'language':
      expect.soft(visibleText).toContain(level === 1 ? '1 步' : '1 step');
      break;
    case 'terminal':
      expect.soft(visibleText).toContain(level === 1 ? 'Terminal first arrival' : 'Terminal expanded output line');
      break;
    case 'plan':
      expect.soft(reference.rows.flatMap(r => r.planStatus)).toContain(level === 1 ? 'in progress' : 'completed');
      expect.soft(reference.rows.flatMap(r => r.planProgress)).toContain(level === 1 ? '0' : '1');
      break;
    case 'subagent':
      if (expanded) {
        const labels = ['', 'Child latest snapshot', 'Child final snapshot', 'Recorded child result'];
        expect.soft(visibleText).toContain(labels[level]);
      } else {
        expect.soft(visibleText).not.toContain('Child latest snapshot');
        expect.soft(visibleText).not.toContain('Child final snapshot');
      }
      break;
    case 'finished-subagent':
      expect.soft(visibleText).not.toContain('Child latest snapshot');
      expect.soft(visibleText).not.toContain('Child final snapshot');
      if (expanded) expect.soft(visibleText).toContain('Recorded child result');
      break;
  }
}

function assertFreshChange(
  kind: Kind,
  expanded: boolean,
  level: Level,
  previous: ReturnType<typeof read>,
  reference: ReturnType<typeof read>,
) {
  if (!reference) throw new Error('Fresh reference must be visible');
  expectVisibleHostValue(kind, expanded, level, reference);
  const changed = compare(previous, reference);
  const invisibleByDesign = kind === 'actor' || (kind === 'group' && !expanded) || kind === 'finished-subagent' || (kind === 'subagent' && !expanded);
  expect.soft(changed.text, 'fresh mount must demonstrate an actual update unless this payload is intentionally hidden or settled').toBe(invisibleByDesign);
  if ((kind === 'terminal' && expanded) || (kind === 'plan' && level === 2) || (kind === 'subagent' && expanded && level >= 2)) {
    expect.soft(changed.geometry, 'fresh reference must show the effect of the new host value on layout').toBe(false);
  }
  return changed;
}

describe('settled transcript host facts match a fresh real Chromium view', () => {
  it.each(kindList.flatMap(k=>[false,true].map(e=>[k,e] as const)))('%s expanded=%s', async (kind,expanded) => {
    await page.viewport(1080,760);
    const turns=fixture(kind);
    const live=mount(kind,turns,0,0);
    const before=await position(live,expanded);
    const samples=[];
    let preceding=before;
    const levels: Level[] = kind==='subagent' ? [1,2,3] : [1,2];
    for(const level of levels) {
      if(level===2){
        live.view.scrollToItem('f92',{align:'start',behavior:'instant'});
        await until('probe group is actually removed from virtual list',()=>!find(live,'anchor-line')&&!find(live,'receipt')&&!find(live,'subject-user')&&!!find(live,'f92'));
      }
      live.publish(level);
      expect(live.state.transcript.state.committedTurns).toBe(live.committed);
      const fresh=mount(kind,turns,level,520);
      const reference=await position(fresh,expanded);
      if(kind==='actor') await until('actor subscription epoch reached the view',()=>live.observedActor()===actorName(level));
      if(level===2)await position(live,expanded);
      else await untilStable('live host update races settle',()=>read(live));
      const observed=read(live);
      if (kind === 'actor' || kind === 'group') {
        const trigger = live.host.querySelector<HTMLButtonElement>('[data-activity-preview]')!;
        trigger.click();
        expect(live.host.querySelector('[data-activity-target]')?.getAttribute('aria-label')).toBe(
          kind === 'actor' ? actorName(level) : groupName(level));
        live.host.querySelector<HTMLElement>(':popover-open')!.hidePopover();
      }
      const change = assertFreshChange(kind, expanded, level, preceding, reference);
      const result=compare(observed,reference);
      expect.soft(observed?.witnesses.map(x=>x?.visible),'previous and next mounted witnesses bracket the changed row').toEqual([true,true]);
      expect.soft(reference?.witnesses.map(x=>x?.visible),'fresh mount brackets the same changed row').toEqual([true,true]);
      expect(live.state.transcript.state.committedTurns).toBe(live.committed);
      samples.push({ level, visibleChange: !change.text, geometryChange: !change.geometry, ...result,
        liveWitnesses: observed?.witnesses, freshWitnesses: reference?.witnesses });
      fresh.dispose(); cleanup.pop();
      preceding=reference;
    }
    if (import.meta.env.VITE_GUGU_HOST_FACT_REPORT === '1') {
      console.log('HOST_FACT ' + JSON.stringify({ kind, expanded, samples }));
    }
    for(const c of samples) {
      expect.soft(c.text, `live text differs from fresh at stage ${c.level}`).toBe(true);
      expect.soft(c.geometry, `live geometry differs from fresh at stage ${c.level}`).toBe(true);
    }
  });
});
