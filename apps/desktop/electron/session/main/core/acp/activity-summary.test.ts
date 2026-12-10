import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TeamAgentActivitySummary } from '../../../../../src/features/team/TeamAgentActivitySummary';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { createActivitySummaryCoordinator, lastSummaryInputId, summaryInputFromTurns, summarySentence, summaryTriggerOf } from './activity-summary-local';
import { createActivitySummaryTransport } from './activity-summary-transport';
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';

const fakeClock={set:(callback:()=>void,wait:number)=>setTimeout(callback,wait),cancel:(timer:ReturnType<typeof setTimeout>)=>clearTimeout(timer)};
function deferred<T>() {
  let resolve!: (value:T) => void;
  const promise=new Promise<T>(done=>{resolve=done});
  return {promise,resolve};
}
afterEach(()=>vi.useRealTimers());

describe('closed rollout activity summary runtime, synthetic only',()=>{
  it('coalesces to the last input after exactly a second, repeats full hours, never while waiting or idle',async()=>{
    vi.useFakeTimers();
    let latest='';
    const io={read:vi.fn(async()=>({inputs:[latest],replies:[]})),
      summarize:vi.fn(async(_id:string,input:{inputs:string[]})=>input.inputs[0]),write:vi.fn(async()=>{}),hide:vi.fn()};
    const c=createActivitySummaryCoordinator(io,fakeClock);
    c.state('a','working'); latest='old'; c.accept('a','first');
    await vi.advanceTimersByTimeAsync(600);
    latest='latest'; c.accept('a','second');
    await vi.advanceTimersByTimeAsync(999); expect(io.summarize).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(io.write.mock.calls).toEqual([['a','latest']]);
    c.accept('a','second'); // replay of the same accepted input
    await vi.advanceTimersByTimeAsync(3_599_000);
    expect(io.summarize).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(io.summarize).toHaveBeenCalledTimes(3);
    c.state('a','waiting'); await vi.advanceTimersByTimeAsync(7_200_000);
    c.state('a','inactive'); c.accept('a','nothing');
    await vi.advanceTimersByTimeAsync(7_200_000);
    expect(io.summarize).toHaveBeenCalledTimes(3);
    c.state('a','working'); c.accept('a','public');
    await vi.advanceTimersByTimeAsync(600);
    c.skip('a','whisper');
    await vi.advanceTimersByTimeAsync(700);
    expect(io.summarize).toHaveBeenCalledTimes(3); c.dispose();
  });

  it('discards old successful responses, clears failed ones, retries only clear on confirmed reconnect',async()=>{
    vi.useFakeTimers();
    const old=deferred<string>(); let allowClear=false;
    const io={read:vi.fn(async()=>({inputs:['synthetic'],replies:[]})),
      summarize:vi.fn().mockReturnValueOnce(old.promise).mockRejectedValueOnce(Error('synthetic')),
      write:vi.fn(async(_id:string,s:string|null)=>{if (s===null&&!allowClear) throw Error('offline')}),hide:vi.fn()};
    const c=createActivitySummaryCoordinator(io,fakeClock);
    c.state('a','working'); c.accept('a','first'); await vi.advanceTimersByTimeAsync(1000);
    c.accept('a','next'); await vi.advanceTimersByTimeAsync(1000);
    old.resolve('旧句'); await vi.advanceTimersByTimeAsync(0);
    expect(io.write.mock.calls).toEqual([['a',null]]);
    expect(io.hide).toHaveBeenCalledWith('a');
    allowClear=true; c.reconnected(); await vi.advanceTimersByTimeAsync(0);
    expect(io.write.mock.calls).toEqual([['a',null],['a',null]]);
    expect(io.summarize).toHaveBeenCalledTimes(2); c.dispose();
  });

  it('keeps the last three eligible messages of each role and discards a whisper and its reply',()=>{
    const u=(id:string,text:string)=>({kind:'message',role:'user',id,text,_meta:{guguOrigin:'manual',guguClientMessageId:id}});
    const a=(id:string,text:string)=>({kind:'message',role:'assistant',id,text});
    const whisper=renderDeliveryEnvelope({route:'chat',messageId:'msg:10000000-0000-4000-8000-000000000001',whisperTo:'user:20000000-0000-4000-8000-000000000002',fromId:'user:30000000-0000-4000-8000-000000000003',from:null,at:'2026-12-10T00:00:00Z',chat:'40000000-0000-4000-8000-000000000004',chatKind:'group',content:'不要外发'});
    const turn={id:'t',items:[u('1','first'),a('a1','reply1'),u('2','second'),a('a2','reply2'),
      u('w',whisper),a('aw','private reply'),u('3','third'),a('a3','reply3'),u('4','fourth'),a('a4','reply4')]} as unknown as TranscriptTurn;
    expect(summaryInputFromTurns([turn])).toEqual({inputs:['second','third','fourth'],replies:['reply2','reply3','reply4']});
    expect(lastSummaryInputId(turn)).toBe('4');
    // Replayed input has no local time, even on a turn that appears live.
    expect(summaryTriggerOf({...turn,startedAt:5000})?.at).toBeUndefined();
    // Steering an old turn still has an actual host arrival time.
    const steered={...turn,startedAt:20,items:[...turn.items,{...u('5','steered'),seq:12,at:5000}]} as unknown as TranscriptTurn;
    expect(summaryTriggerOf(steered)).toEqual({id:'5',at:5000,eligible:true});
    expect(summarySentence('超过'.repeat(11))).toBeNull();
    expect(summarySentence('一句\n另一句')).toBeNull();
  });

  it('shares a seat login ticket, never sends transcript in ticket/write, and refuses another relay or account',async()=>{
    const expiry=new Date(Date.now()+900_000).toISOString();
    const response={purpose:'agent_activity_summary',team_id:'t',member_id:'m',model:'only',protocol:'openai-chat-completions',
      relay_url:'https://model.example.invalid',expires_at:expiry,token:'synthetic-gateway-ticket'};
    const fetch=vi.fn(async(url:string,_init:RequestInit)=>new Response(JSON.stringify(url.endsWith('model-access') ? response : {
      choices:[{message:{content:'正在写文档'}}],
    }),{status:200}));
    const scope={accessToken:'synthetic-auth',loginId:'login',teamId:'t',memberId:'m'};
    const transport=createActivitySummaryTransport({url:'https://api.example.invalid',anonKey:'fixture'},response.relay_url,fetch);
    const signal=new AbortController().signal;
    const source={inputs:['fixture-private-input'],replies:['fixture-reply']};
    const okay=async()=>true;
    expect(await Promise.all([transport.summarize(scope,source,signal,okay),transport.summarize(scope,source,signal,okay)]))
      .toEqual(['正在写文档','正在写文档']);
    await transport.write(scope,'agent','正在写文档');
    expect(fetch.mock.calls.map(call=>call[0])).toEqual([
      'https://api.example.invalid/functions/v1/model-access',
      'https://model.example.invalid/v1/chat/completions',
      'https://model.example.invalid/v1/chat/completions',
      'https://api.example.invalid/rest/v1/rpc/team_agent_activity_summary_write',
    ]);
    expect(String(fetch.mock.calls[0][1].body)).not.toContain('fixture-private-input');
    expect(String(fetch.mock.calls[1][1].body)).toContain('fixture-private-input');
    expect(String(fetch.mock.calls[3][1].body)).not.toContain('fixture-private-input');
    const rogue=vi.fn(async()=>new Response(JSON.stringify({...response,relay_url:'https://other.example.invalid'})));
    await expect(createActivitySummaryTransport({url:'https://api.example.invalid',anonKey:'fixture'},response.relay_url,rogue)
      .summarize(scope,source,signal,okay)).rejects.toThrow('Unverified');
    expect(rogue).toHaveBeenCalledTimes(1);
    await expect(transport.summarize(scope,source,signal,async()=>false)).rejects.toThrow('login changed');
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});

it('renders only an authorized working/waiting sentence in the shared team card; not shared is distinct from empty',()=>{
  const render=(state:'working'|'waiting'|'idle'|'archived',summary:unknown,hidden=false)=>
    renderToStaticMarkup(createElement(TeamAgentActivitySummary,{owner:'同事',language:'zh',state,summary,hidden}));
  expect(render('idle',{state:'not_shared',text:'不能泄漏'})).toBe('<span>同事没公开它在干什么</span>');
  expect(render('working',{state:'ready',text:'正在改文档'})).toBe('<span>正在改文档</span>');
  expect(render('waiting',{state:'ready',text:'正在等人'})).toBe('<span>正在等人</span>');
  expect(render('archived',{state:'ready',text:'不能泄漏'})).toBe('');
  expect(render('idle',{state:'ready',text:'不能泄漏'})).toBe('');
  expect(render('working',{state:'ready',text:'不能泄漏'},true)).toBe('');
  expect(render('waiting',{state:'empty'})).toBe('');
});
