export type AgentActivitySummaryValue = {state:'not_shared'} | {state:'empty'} | {state:'ready';text:string};

export function readAgentActivitySummary(value: unknown): AgentActivitySummaryValue | undefined {
  if (!value || typeof value!=='object') return;
  const row=value as Record<string,unknown>;
  if (row.state==='not_shared') return {state:'not_shared'};
  if (row.state==='empty') return {state:'empty'};
  if (row.state==='ready' && typeof row.text==='string' && row.text.trim()===row.text
    && row.text && Array.from(row.text).length<=20 && !/[\u0000-\u001f\u007f]/.test(row.text)) return {state:'ready',text:row.text};
}

/** Shared by a team Agent row/card, not its totals. Leave the existing status
 * visible regardless. A missing projection means an older backend. */
export function TeamAgentActivitySummary({summary,owner,state,language,hidden=false}:{
  summary:unknown; owner:string; state:'working'|'waiting'|'idle'|'archived'; language:'zh'|'en'; hidden?:boolean;
}) {
  const value=readAgentActivitySummary(summary);
  if (value?.state==='not_shared') return <span>{language==='zh' ? `${owner}没公开它在干什么` : `${owner} hasn’t shared what this agent is doing`}</span>;
  if (value?.state!=='ready' || hidden || (state!=='working' && state!=='waiting')) return null;
  return <span>{value.text}</span>;
}
