import { useEffect, useMemo } from 'react';
import { runtimeModelId } from '@gugu/session-core/models/custom-model';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import { composerModelTriggerLabel, composerTriggerEffort } from '@gugu/session-ui/react/components';
import { replica, useEntry, useReplica, valueOf } from '@/lib/replica';
import { AgentIcon } from '@renderer/lib/components/agent-icon';
import { resolveModelProvider } from './model-provider';
import { modelProviderIcon } from './model-provider-icon';

/**
 * The words on the new-agent box's agent and model controls. ❌ Nothing else goes in: it is written to disk, and what it
 * is read from (the other computer's agent list and settings) can hold keys.
 */
export type ShownControls = {
  agent: { id: string; name: string };
  /** `markOf`: the id its vendor mark is told from. */
  model: { name: string; label: string; markOf: string; effort: string | null } | null;
};

/**
 * @@@last-shown-controls - naming the agent and model on another computer takes three reads of it, one after another
 * (agent list, model catalog, credential). Until they land the box draws what it read the last time; nothing is chosen or
 * sent from it, the send waits for the reads. `from` is everything that picks the pair and is known without them (the
 * defaults, the start memory, this box's own picks): after any of it changes, nothing kept matches.
 */
export const lastShownControls = replica({
  name: 'lastShownControls',
  scope: 'account',
  networkMode: 'always',
  fresh: Infinity,
  persist: { maxBytes: 2048, maxEntries: 16 },
  read: (_owner, _machine: string, _from: string): Promise<ShownControls> =>
    Promise.reject(new Error('lastShownControls is only written')),
});

type Option = { name: string };

/** What the controls read now, picked field by field (❌ a spread of an option or an agent). */
export function shownControls(input: {
  agent: { id: string; name: string } | undefined;
  modelOptions: Record<string, Option>;
  optionId: string | undefined;
  platformModel: string | null;
  efforts: Record<string, Option> | null;
  effort: string | null;
  defaultEffort: string | null;
}): ShownControls | null {
  const { agent, modelOptions, optionId, platformModel } = input;
  if (!agent) return null;
  const option = optionId ? modelOptions[optionId] : undefined;
  const efforts = Object.entries(input.efforts ?? {}).map(([id, { name }]) => ({ id, name }));
  return {
    agent: { id: agent.id, name: agent.name },
    model: optionId && option
      ? {
          name: option.name,
          label: composerModelTriggerLabel(option.name, Object.values(modelOptions).map(({ name }) => name)),
          markOf: platformModel ?? runtimeModelId(optionId) ?? optionId,
          effort: composerTriggerEffort(efforts, input.effort ?? undefined, input.defaultEffort ?? undefined)?.name ?? null,
        }
      : null,
  };
}

/**
 * Keeps what the controls read (`now`, null while they do not) and, while they are being read (`reading`), answers with
 * what was kept, ready for the composer.
 */
export function useLastShownControls(machine: string | null, from: string | null, now: ShownControls | null, reading: boolean) {
  const args: [string, string] | null = from ? [machine ?? 'local', from] : null;
  const kept = valueOf(useReplica(lastShownControls, args, { read: false }));
  const entry = useEntry(lastShownControls, args);
  const words = now && JSON.stringify(now);
  // Follows what this box read, ❌ what is kept: two boxes on one entry that read differently would rewrite each other
  // for ever.
  useEffect(() => {
    if (now) entry?.set(now);
  }, [entry, words]);
  return useMemo(() => {
    if (!reading || !kept) return undefined;
    const { agent, model } = kept;
    return {
      agent: { name: agent.name, icon: <AgentIcon id={agent.id as AgentProviderId} size={16} className="rounded-sm" /> },
      model: model
        ? { name: model.label, icon: modelProviderIcon(resolveModelProvider(model.markOf, model.name)), effort: model.effort ?? undefined }
        : undefined,
    };
  }, [reading, kept]);
}
