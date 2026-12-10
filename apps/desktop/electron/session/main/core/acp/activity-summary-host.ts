import type { TranscriptTurn } from '@gugu/session-core/acp';
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config';
import { loginSessionIdFromSupabaseAccessToken, userIdFromSupabaseAccessToken } from '@gugu/core/cloud/runtimeAuthProvider';
import { egress } from '@gugu/core/shared/egress';
import { currentAccountAccessToken } from '@main/core/apps/account-token';
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer';
import { journalTurns } from '@main/core/sessions/session-journal';
import { nativePublicationContext } from '@main/core/sessions/native-publication-host';
import { createActivitySummaryCoordinator, summaryTriggerOf, summaryInputFromTurns, type ActivitySummaryState } from './activity-summary-local';
import { createActivitySummaryTransport, type SummaryScope } from './activity-summary-transport';

// Feature is not released. Its reviewed official model gateway origin must be
// configured as part of that future release, not by a transcript, client config
// or arbitrary URL returned by a ticket.
const releasedRelay: string | null = null;
const hidden = new Set<string>();
export const localActivitySummaryHidden = (agentId:string):boolean => hidden.has(agentId);
type Binding = { owner:string; agent:string; device:string; scope:SummaryScope };
const tuple=(b:Binding)=>[b.owner,b.agent,b.device,b.scope.loginId,b.scope.teamId,b.scope.memberId].join('/');

function localSeat(accessToken:string): SummaryScope|null {
  const loginId=loginSessionIdFromSupabaseAccessToken(accessToken);
  try {
    const raw=JSON.parse(Buffer.from(accessToken.split('.')[1],'base64url').toString('utf8'));
    const meta=raw.app_metadata;
    if (!loginId || meta?.gugu_account_kind!=='team_member' || typeof meta.gugu_team_id!=='string'
      || typeof meta.gugu_member_id!=='string' || !meta.gugu_team_id || !meta.gugu_member_id) return null;
    return {accessToken,loginId,teamId:meta.gugu_team_id,memberId:meta.gugu_member_id};
  } catch { return null }
}

async function resolveBinding(sessionId:string):Promise<Binding|null> {
  const token=await currentAccountAccessToken();
  const scope=token ? localSeat(token) : null;
  if (!scope) return null;
  const actual=await nativePublicationContext(sessionId);
  if (!actual?.agentUserId || actual.ownerUserId!==userIdFromSupabaseAccessToken(scope.accessToken)) return null;
  return {owner:actual.ownerUserId,agent:actual.agentUserId,device:actual.deviceId,scope};
}

function activityState(sessionId:string):ActivitySummaryState {
  const r=agentStatusWriter.currentReading(sessionId);
  return r?.status==='needs_user' ? 'waiting' : r?.status==='working' && r.detail!=='parked' ? 'working' : 'inactive';
}

/** This subscribes to the existing host live turn and real status. Nothing is
 * observed or sent in shipping builds until the separately reviewed release. */
export function openHostActivitySummary() {
  if (!releasedRelay) return null;
  const transport=createActivitySummaryTransport({url:getSupabaseUrl(),anonKey:getSupabaseAnonKey()},releasedRelay,
    (url,init)=>egress.fetch(url,init));
  const attachedAt=Date.now();
  const latest=new Map<string,TranscriptTurn>();
  const bindings=new Map<string,Binding>();
  const observed=new Map<string,string>();
  const offers=new Map<string,{id:string;eligible:boolean}>();
  let disposed=false;
  const captured=async (id:string):Promise<Binding> => {
    const before=bindings.get(id);
    const current=await resolveBinding(id);
    if (!before || !current || tuple(before)!==tuple(current)) throw new Error('Activity summary host or login changed');
    return current;
  };
  const coordinator=createActivitySummaryCoordinator({
    async read(id) {
      await captured(id);
      const active=latest.get(id);
      if (active && !summaryTriggerOf(active)?.eligible) return {inputs:[],replies:[]};
      const turns=(await journalTurns(id)).slice(-12);
      return summaryInputFromTurns(active ? [...turns.filter(turn=>turn.id!==active.id),active] : turns);
    },
    async summarize(id,transcript,signal) {
      const binding=await captured(id);
      return transport.summarize(binding.scope,transcript,signal,async () => {
        try { return !disposed && tuple(await captured(id))===tuple(binding) } catch { return false }
      });
    },
    async write(id,summary) {
      const binding=await captured(id);
      await transport.write(binding.scope,binding.agent,summary);
      if (summary===null) hidden.add(binding.agent); else hidden.delete(binding.agent);
    },
    hide(id) { const binding=bindings.get(id); if (binding) hidden.add(binding.agent); },
  });

  const stopStatus=agentStatusWriter.on('agent:status',event=>{
    if (disposed || !bindings.has(event.sessionId)) return;
    const mode=activityState(event.sessionId);
    coordinator.state(event.sessionId,mode);
    if (mode==='inactive') latest.delete(event.sessionId);
    else {
      const offered=offers.get(event.sessionId);
      if (offered && latest.has(event.sessionId)) {
        offers.delete(event.sessionId);
        if (offered.eligible) coordinator.accept(event.sessionId,offered.id);
        else coordinator.skip(event.sessionId,offered.id);
      }
    }
  });
  let stopCloud: (()=>void) | undefined;
  void import('../../../../supabase').then(({onElectronCloudAnswer})=>{
    if (!disposed) stopCloud=onElectronCloudAnswer(()=>coordinator.reconnected());
  }).catch(()=>{/* Next confirmed host state can still flush a pending clear. */});

  return {
    observe(id:string,turn:TranscriptTurn|null) {
      if (disposed || !turn || turn.outcome || turn.endedAt!==undefined) return;
      latest.set(id,turn);
      const input=summaryTriggerOf(turn);
      if (!input || observed.get(id)===input.id) return;
      observed.set(id,input.id);
      // The turn's clock may belong to the remote sender or precede a
      // new steer. Only the reducer's local message-arrival time is live.
      if (input.at!==undefined && input.at>=attachedAt) offers.set(id,input);
      else offers.delete(id);
      // Resolve only the host's already-owned session, never provision an
      // agent just to summarize. Exclude replayed inputs on attaching/recovery.
      void resolveBinding(id).then(binding=>{
        if (disposed || !binding || observed.get(id)!==input.id || !latest.has(id)) return;
        const prior=bindings.get(id);
        if (prior && tuple(prior)!==tuple(binding)) {
          coordinator.forget(id);
          transport.clearTicket();
        }
        bindings.set(id,binding);
        const mode=activityState(id);
        coordinator.state(id,mode);
        const offered=offers.get(id);
        if (offered && mode!=='inactive') {
          offers.delete(id);
          if (offered.eligible) coordinator.accept(id,offered.id); else coordinator.skip(id,offered.id);
        }
      }).catch(()=>{/* No transcript or provider error is logged. */});
    },
    dispose() {
      disposed=true; stopStatus(); stopCloud?.(); coordinator.dispose(); transport.clearTicket();
      latest.clear(); bindings.clear(); observed.clear(); offers.clear(); hidden.clear();
    },
  };
}
