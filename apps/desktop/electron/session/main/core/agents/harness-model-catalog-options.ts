import { flattenSelectOptions } from '@gugu/session-core/acp';
import type { SessionCommandDefinition } from '@gugu/session-core/acp';
import type { SessionConfigSelectOptions } from '@agentclientprotocol/sdk';
import type { HarnessCatalogState, HarnessModelChoice } from './harness-model-catalog-types';

/**
 * 一项 `select` 型 configOption → 选项列表。模型与档位是同一种形状，写两遍就会漂。
 * 协议只给 value/name/description，这里也只取这三样 —— 没有的不编。
 */
export function toChoices(option: RawConfigOption | undefined): HarnessModelChoice[] {
  const out: HarnessModelChoice[] = [];
  for (const raw of flattenSelectOptions(option?.options)) {
    if (typeof raw?.value !== 'string' || !raw.value) continue;
    out.push({
      id: raw.value,
      name: typeof raw.name === 'string' && raw.name ? raw.name : raw.value,
      ...(typeof raw.description === 'string' && raw.description
        ? { description: raw.description }
        : {}),
    });
  }
  return out;
}

export interface RawConfigOption {
  id?: string;
  configId?: string;
  category?: string;
  type?: string;
  currentValue?: unknown;
  options?: SessionConfigSelectOptions;
}

export function toAvailableModels(raw: unknown[] | undefined): HarnessModelChoice[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((model) => {
    if (!model || typeof model !== 'object') return [];
    const entry = model as { modelId?: unknown; id?: unknown; name?: unknown; description?: unknown };
    const id = typeof entry.modelId === 'string' ? entry.modelId : typeof entry.id === 'string' ? entry.id : '';
    if (!id) return [];
    return [{
      id,
      name: typeof entry.name === 'string' && entry.name ? entry.name : id,
      ...(typeof entry.description === 'string' && entry.description ? { description: entry.description } : {}),
    }];
  });
}

export function describe(state: HarnessCatalogState): string {
  switch (state.kind) {
    case 'ready':
      return `${state.models.length} 条（当前 ${state.selected ?? '—'}）`;
    case 'auth-required':
      return `需要登录（${state.authMethods.map((m) => m.id).join('/') || '未提供方式'}）`;
    default:
      return state.kind;
  }
}

/** ACP `AvailableCommand`s as the session reducer keeps them (name, description, the input hint). */
export function toCommands(raw: unknown): SessionCommandDefinition[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) => {
    const command = entry as { name?: unknown; description?: unknown; input?: { hint?: unknown } | null } | null;
    if (typeof command?.name !== 'string' || !command.name) return [];
    const hint = typeof command.input?.hint === 'string' ? command.input.hint : undefined;
    return [{ name: command.name, description: typeof command.description === 'string' ? command.description : '', ...(hint ? { input: { hint } } : {}) }];
  });
}
