import { isDeliveryEnvelope, readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { TranscriptMessage, TranscriptTurn } from '@gugu/session-core/acp';

export type ActivitySummaryInput = { inputs: string[]; replies: string[] };
export type ActivitySummaryState = 'working' | 'waiting' | 'inactive';
const empty = '[NO_REPLY]';

function inputSegments(item: TranscriptMessage, turnId:string): { id: string; text: string }[] {
  if (item.attachments?.length || item.annotations?.length || /\[(?:Folder file|Image attached at local path:|File at local path:)/.test(item.text)) return [];
  const wrapped = readDeliveryEnvelope(item.text);
  if (wrapped) {
    return wrapped.segments.flatMap(({facts,body}) => facts?.route==='chat' && facts.messageId && !facts.whisperTo && body.trim()
      ? [{id:facts.messageId,text:body}] : []);
  }
  if (isDeliveryEnvelope(item.text) || /^\s*<gugu_deliver/i.test(item.text) || item._meta?.guguOrigin!=='manual' || !item.text.trim()) return [];
  const nativeId = item._meta?.guguClientMessageId;
  return [{id:typeof nativeId==='string' && nativeId ? nativeId : turnId+':'+item.id,text:item.text}];
}

// An excluded newest input still invalidates a previous pending trigger. An
// earlier public segment in a batched envelope never stands in for a later whisper.
export function summaryTriggerOf(turn: TranscriptTurn): { id:string; eligible:boolean; at?:number } | undefined {
  const message=turn.items.findLast(item=>item.kind==='message' && item.role==='user');
  if (message?.kind!=='message') return;
  const envelope=readDeliveryEnvelope(message.text);
  const last=envelope?.segments.at(-1);
  const eligible=inputSegments(message,turn.id);
  if (envelope) {
    const id=last?.facts?.messageId ?? turn.id+':'+message.id;
    return {id,eligible:eligible.some(event=>event.id===id),at:message.at};
  }
  return {id:eligible[0]?.id ?? turn.id+':'+message.id,eligible:eligible.length>0,at:message.at};
}
export function lastSummaryInputId(turn: TranscriptTurn): string | undefined {
  const event=summaryTriggerOf(turn);
  return event?.eligible ? event.id : undefined;
}

/** Message-scoped privacy: reply segments following a whisper or ambiguous
 * envelope stay excluded until the next unambiguously allowed input. */
export function summaryInputFromTurns(turns: readonly TranscriptTurn[]): ActivitySummaryInput {
  const inputs: string[] = [], replies: string[] = [];
  const seen = new Set<string>();
  let maySendReply = false;
  const remember = (list: string[], value: string) => { list.push(value); if (list.length>3) list.shift() };
  for (const turn of turns) for (const item of turn.items) {
    if (item.kind!=='message') continue;
    if (item.role==='user') {
      const allowed = inputSegments(item,turn.id);
      const envelope = readDeliveryEnvelope(item.text);
      maySendReply = allowed.length>0 && (!envelope || allowed.length===envelope.segments.length);
      for (const event of allowed) if (!seen.has(event.id)) {
        seen.add(event.id); remember(inputs,event.text);
      }
    } else if (item.role==='assistant' && maySendReply && !item.ownerNotification
      && !item.attachments?.length && !item.annotations?.length && item.text.trim() && item.text.trim()!==empty) {
      const replyId='reply:'+turn.id+':'+item.id;
      if (!seen.has(replyId)) { seen.add(replyId); remember(replies,item.text) }
    }
  }
  return {inputs,replies};
}

export function summarySentence(value: unknown): string | null {
  if (typeof value!=='string') return null;
  const trimmed=value.trim();
  return trimmed && Array.from(trimmed).length<=20 && !/[\r\n\u0000-\u001f\u007f]/.test(trimmed) && trimmed!==empty ? trimmed : null;
}

type Clock = {
  set(callback: () => void, wait: number): ReturnType<typeof setTimeout>;
  cancel(timer: ReturnType<typeof setTimeout>): void;
};
type Serial = {state: ActivitySummaryState; latest?: string; epoch: number; timer?: ReturnType<typeof setTimeout>; timerKind?: 'hour' | 'tail';
  active?: Promise<void>; abort?: AbortController; queued?: number; clear?: boolean; ready?: boolean};
type IO = {
  read(key: string): Promise<ActivitySummaryInput>;
  summarize(key: string, transcript: ActivitySummaryInput, signal: AbortSignal): Promise<string>;
  write(key: string, summary: string | null): Promise<void>;
  // The local UI must not display old text during a failed network clear.
  hide(key: string): void;
};

export function createActivitySummaryCoordinator(io: IO, clock: Clock = {
  set(callback,wait) { const timer=setTimeout(callback,wait); timer.unref?.(); return timer; },cancel:clearTimeout,
}) {
  const sessions = new Map<string,Serial>();
  const serial = (key:string): Serial => {
    let work=sessions.get(key);
    if (!work) { work={state:'inactive',epoch:0}; sessions.set(key,work) }
    return work;
  };
  let closed=false;
  const stillCurrent = (state:Serial,epoch:number) => !closed && state.epoch===epoch;
  const cancelTimer = (work: Serial) => {
    if (work.timer!==undefined) clock.cancel(work.timer);
    work.timer=undefined;
    work.timerKind=undefined;
  };
  const schedule = (key:string,work:Serial,wait:number,kind:'hour' | 'tail') => {
    cancelTimer(work);
    work.timerKind=kind;
    work.timer=clock.set(() => {
      work.timer=undefined; work.timerKind=undefined;
      if (closed || work.state==='inactive' || kind==='hour' && work.state!=='working') return;
      work.queued=work.epoch;
      pump(key,work);
      if (work.state==='working') schedule(key,work,kind==='tail' ? 3_599_000 : 3_600_000,'hour');
    },wait);
  };
  const flushClear = async (key:string,work:Serial) => {
    if (!work.clear) return true;
    try { await io.write(key,null); work.clear=false; return true; } catch { return false; }
  };
  const pump = (key:string,work:Serial) => {
    if (closed || work.active || !work.clear && work.queued===undefined) return;
    const epoch = work.queued, startedEpoch = work.epoch;
    work.queued=undefined;
    work.active=(async () => {
      if (!await flushClear(key,work)) return;
      if (epoch===undefined || !stillCurrent(work,epoch) || work.state==='inactive') return;
      const abort=new AbortController();
      work.abort=abort;
      try {
        const transcript=await io.read(key);
        if (!stillCurrent(work,epoch) || transcript.inputs.length===0) return;
        const sentence=summarySentence(await io.summarize(key,transcript,abort.signal));
        if (!stillCurrent(work,epoch)) return;
        if (!sentence) throw new Error('Invalid activity summary');
        await io.write(key,sentence);
        if (stillCurrent(work,epoch)) work.ready=true;
      } catch {
        if (!stillCurrent(work,epoch)) return;
        io.hide(key);
        work.ready=false;
        work.clear=true;
        await flushClear(key,work);
      } finally {
        if (work.abort===abort) work.abort=undefined;
      }
    })().finally(() => {
      work.active=undefined;
      if (!closed && (work.queued!==undefined || work.clear && work.epoch!==startedEpoch)) pump(key,work);
    });
  };
  return {
    state(key:string,next:ActivitySummaryState) {
      if (closed) return;
      const work=serial(key);
      if (work.state===next) return;
      work.state=next;
      if (work.timerKind!=='tail' || next==='inactive') cancelTimer(work);
      if (next==='working' && work.timer===undefined) schedule(key,work,3_600_000,'hour');
      else if (next==='inactive') {
        work.epoch++;
        work.queued=undefined;
        work.abort?.abort();
        if (work.ready || work.active || work.clear) { work.ready=false; work.clear=true; io.hide(key); pump(key,work) }
      }
    },
    accept(key:string,id:string) {
      if (closed) return;
      const work=serial(key);
      if (!id || work.latest===id || work.state==='inactive') return;
      work.latest=id; work.epoch++;
      work.queued=undefined;
      work.abort?.abort();
      // Keep one latest tail trigger, never send the superseded input.
      schedule(key,work,1000,'tail');
    },
    skip(key:string,id:string) {
      if (closed) return;
      const work=serial(key);
      if (!id || work.latest===id) return;
      work.latest=id; work.epoch++; work.queued=undefined;
      cancelTimer(work); work.abort?.abort();
      if (work.ready || work.active || work.clear) {
        work.ready=false; work.clear=true; io.hide(key); pump(key,work);
      }
      if (work.state==='working') schedule(key,work,3_600_000,'hour');
    },
    forget(key:string) {
      const work=sessions.get(key);
      if (!work) return;
      cancelTimer(work); work.epoch++; work.queued=undefined; work.clear=false;
      work.abort?.abort(); sessions.delete(key);
    },
    reconnected() { for (const [key,work] of sessions) if (work.clear) pump(key,work); },
    dispose() {
      closed=true;
      for (const work of sessions.values()) { cancelTimer(work); work.abort?.abort() }
      sessions.clear();
    },
  };
}
