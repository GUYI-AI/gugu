import { GUGU_CATALOG_EMPTY_REASON, guguCatalogReasonCode } from '@gugu/session-core/session-record/contract'
import { platformOptionId } from '@shared/platform-model-id'
import { log } from '@main/lib/logger'
import { getPlatformModelCatalogResolver, type PlatformModelCatalogSnapshot } from './platform-model-catalog-hook'
import type { SessionModelChoice, SessionTransport } from './session-discovery'

export type PlatformCatalogAvailability = { available: true } | { available: false; reason: string | null }

export async function readPlatformCatalog(providerId: string, surface: 'acp' | 'tui'): Promise<PlatformModelCatalogSnapshot | null> {
  const resolver = getPlatformModelCatalogResolver()
  if (!resolver) return null
  return resolver({ providerId, surface })
}

/** transport(产品语言)→ session surface(能力包语言)。两套词在别处已经这么对,这里只是转一次。 */
export function surfaceOfTransport(transport: SessionTransport): 'acp' | 'tui' {
  return transport === 'acp' ? 'acp' : 'tui'
}

/**
 * 咕咕那一组。宿主没装钩子(测试、或宿主还没 boot 完)= 这一组缺席,理由为 null ——
 * 我们**编不出**用户看得懂的原因,只有宿主答上来了才有话可说(与 composer 那侧同一口径)。
 *
 * ⚠️ **解析器抛了也只让这一组缺席**,❌ 不连累 harness 自家那一组。宿主那侧的合同原话是
 * 「harness 自家模型那一组必须照常可选,平台分组读不出来只是少一组」——两侧要说同一句话。
 * `reason` 只装原因码(`guguCatalogReasonCode`,各端翻译);抛出的原话进日志 —— 这一格会被转给
 * 别的机器、画进它的新建框,原文进去就是英文诊断直接给人看(#6264)。
 */
export async function platformGroupFrom(
  deps: { getPlatformCatalog: typeof readPlatformCatalog },
  harnessId: string,
  transport: SessionTransport,
): Promise<{ models: SessionModelChoice[]; meta: PlatformCatalogAvailability }> {
  let snapshot: PlatformModelCatalogSnapshot | null
  try {
    snapshot = await deps.getPlatformCatalog(harnessId, surfaceOfTransport(transport))
  } catch (error) {
    log.warn('[session-discovery] platform catalog resolver failed', { harnessId, transport, error: String(error) })
    return { models: [], meta: { available: false, reason: guguCatalogReasonCode('service-unavailable') } }
  }
  // 两种「空」各说各的原因:一个说不出原因的空组,在界面上只能落成一个英文占位词,人和 agent 都没法据此行动。
  if (!snapshot) return { models: [], meta: { available: false, reason: guguCatalogReasonCode('host-not-ready') } }
  if (snapshot.models.length === 0) {
    return {
      models: [],
      meta: { available: false, reason: snapshot.catalogError ?? GUGU_CATALOG_EMPTY_REASON },
    }
  }
  return {
    models: snapshot.models.map((model) => ({
      id: platformOptionId(model.id),
      name: model.displayName,
      source: 'gugu' as const,
      ...(model.creditMultiplier !== null ? { credit_multiplier: model.creditMultiplier } : {}),
      ...(model.reasoningEfforts ? { reasoning_efforts: [...model.reasoningEfforts] } : {}),
      ...(model.requiresMembership ? { requires_membership: true as const } : {}),
      ...(model.hidden ? { hidden: true as const } : {}),
    })),
    meta: { available: true },
  }
}

/**
 * 只要咕咕那一组 —— 给 `session_spawn` 校验一个 `platform:` 取值用。
 *
 * ⚠️ 刻意**不**走 `listLocalModels`:那条路会先 `ensureProbed()`(全机依赖探测)、再对 harness 起一次
 * 活的 ACP `session/new` 冷启(实测光 boot `mimo` 就 3.8s)。而校验一个平台 id **一样都用不到**,
 * spawn 那一侧还背着 3s 的动作预算。要什么问什么。
 */
export async function listLocalPlatformModels(
  harnessId: string,
  transport: SessionTransport,
): Promise<{ models: SessionModelChoice[]; meta: PlatformCatalogAvailability }> {
  return platformGroupFrom({ getPlatformCatalog: readPlatformCatalog }, harnessId, transport)
}
