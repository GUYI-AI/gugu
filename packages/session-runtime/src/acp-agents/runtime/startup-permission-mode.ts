import {
  canRepresentPermissionMode,
  classifyProviderPermissionMode,
  permissionModeSupportsBillingRoute,
  isTopPermissionRung,
  resolvePermissionModeFallback,
  resolveSessionPermissionMode,
} from '@gugu/session-core/acp';
import { resolveUnitDelivery } from '@gugu/session-core/agents/plugins';
import type { SessionRecord, StartupNotice } from './session-manager-record';
import type { AcpRuntimeDeps, AcpStartInput } from './types';

export async function applyConfiguredPermissionMode(
  deps: Pick<AcpRuntimeDeps, 'agentHost' | 'logger'>,
  record: SessionRecord,
  input: AcpStartInput
): Promise<StartupNotice | null> {
  const provider = deps.agentHost.get(input.providerId);
  if (input.permissionMode === 'ai-review' && !provider?.capabilities.autoApprove.modes?.['ai-review']) {
    throw new Error('This harness does not support AI review');
  }
  if (!permissionModeSupportsBillingRoute(
    resolveSessionPermissionMode(input),
    provider?.capabilities.autoApprove.modes,
    input.platformModel ? 'platform' : input.billingRoute ?? 'unknown',
  )) throw new Error('This permission tier is unavailable for the session billing route');
  if (provider?.capabilities.acp.sessionModes === 'none') return null;
  // 「用 agent 自己的设置」:不切任何档,agent 开在它自己配置的那一档上。
  if (resolveSessionPermissionMode(input) === 'own') return null;
  if (provider?.capabilities.autoApprove.kind !== 'supported') return null;
  // 只读**权限那一维**的声明:三维各自声明(见 `LiveSettingsCapability`),量过模型那一维的家
  // 不因此就「声明了权限」—— 那一维缺席时仍走下面「未声明」那条规则。
  const permissionSetting = provider.capabilities.acp.liveSettings?.permission;
  // Any permissive fallback below is explicitly startup-only. A live mutation never reaches
  // this method; it is handled by SessionCell's serialized setting authority and must fail when
  // the provider cannot confirm the requested value.
  const allowStartupDowngrade = permissionSetting ? permissionSetting.allowStartupDowngrade !== false : true;
  // 与界面、终端腿同一个函数。生产调用方(runtime-process/host.ts 的启动包装,本机与远端机器都是它)
  // 在下发前就解析出显式档;❌ 「什么都没带就不碰档」—— 那等于把选档交给 harness 自己(#7366)。
  const wanted = resolveSessionPermissionMode(input);
  // A launch tier went into the process with its argument (`atLaunch`): there is no mode to set.
  if (provider.capabilities.autoApprove.modes?.[wanted]?.atLaunch) return null;
  // 有些 harness 的「完全访问」不是它会自报的 mode,而是**会话包在 spawn 那一刻已兑现的**:
  // opencode 把完全访问写成 permission 规则(`{"*":"allow"}`,由 units.autonomy 落进
  // OPENCODE_CONFIG_CONTENT);grok 更彻底 —— 它的 ACP server 结构上恒为完全访问,从不发
  // `session/request_permission`、`session/new` 里连档位表都不报(P3f 实测,#4658)。这类家的
  // 缺档有两种形状:要么整张 modeOptions 缺席(grok),要么报了但表里没有「完全访问」这一档
  // (opencode 只报 build/plan)。两种都不是错,照旧抛就变成「用户要完全访问 ⇒ 会话起不来」。
  //
  // ⚠️ 放行卡得很死,❌ 不是把 throw 软化掉:
  //  · 只对 `full-access` —— 会话包自治维只能**精确**表达这一档(另一档 approval-required
  //    分不出 plan / read-only / edit),拿它冒充用户选的那一档就是骗人,那些情况必须继续响亮失败。
  //  · 且该家 **acp 腿**的 units.autonomy 确实是 native —— 经 `resolveUnitDelivery` 按腿解析,
  //    ❌ 别扁平读 `.kind`:per-surface 的 `.kind` 既不是 native 也不是 none,扁平读会把
  //    「这条腿 native」误判成不 native(grok 的 autonomy 正是 per-surface,只有 acp 那条 native)。
  const bundleDeliversFullAccess =
    wanted === 'full-access'
    && resolveUnitDelivery(
      provider.capabilities.sessionBundle.units.autonomy,
      'acp'
    ).kind === 'native';
  // 清单漏了 liveSettings 声明 —— 那是**本仓自己的 bug**。这里此前是一句无条件 throw,
  // 于是我们自己的一个清单错误会让用户**一条会话都打不开**。
  //
  // ⚠️ 但这一维不能照模型那条无脑放行:权限档位放行错了方向,会让会话跑在**比用户所选更松**
  // 的档上(claude 的 ACP 适配器默认档实测就是 `bypassPermissions`,全部工具调用自动批准)。
  // ⇒ 沿用本函数下面那条已有的判据,❌ 不另发明一条:**只有当用户要的就是阶梯顶端时**,
  //   「跑在这家自己的默认档上」才不可能比他要的更松 —— 那时照常开会话;更严的档仍然响亮失败,
  //   因为「悄悄给了更多权限」比「这条会话打不开」更坏。
  if (!permissionSetting) {
    if (isTopPermissionRung(wanted)) {
      deps.logger.error(
        'SessionManager: provider host omits the live permission setting; session opens on the provider default permission mode',
        { sessionId: input.sessionId, providerId: input.providerId, wanted }
      );
      return null;
    }
    const error = new Error(
      `Provider '${input.providerId}' did not declare a live permission setting`,
    );
    error.name = 'LiveSettingUndeclared';
    throw error;
  }
  // 这一家的档位**不经 ACP 设**(权限一维声明 unsupported,或 reload-session:换档 = 带新档重起),而 acp 腿的
  // 自治维由会话包兑现 ⇒ 用户所选的那一档在 spawn 那刻已经精确落进进程(dsh:物化器按同一个档写进 `--patch`
  // 的权限插件,表外的档在物化时就响亮失败)。这里没有可设的东西,❌ 再去找它不报的档位表。
  const bundleDeliversTier = (permissionSetting.channel === 'unsupported' || permissionSetting.channel === 'reload-session')
    && resolveUnitDelivery(provider.capabilities.sessionBundle.units.autonomy, 'acp').kind === 'native';
  if (bundleDeliversTier) return null;
  const options = record.cell.config.modeOptions;
  if (!options) {
    // 该档已在 spawn 那刻由会话包兑现(见上) —— grok 走这条:它一个档位都不报。
    if (bundleDeliversFullAccess) return null;
    // 阶梯顶端 ⇒ 无论这家自己默认跑在哪一档,都不可能比用户所选的更松 ⇒ 照常开会话。
    // ❌ 不是把 throw 软化掉:更严的档走到这里仍然失败(见 isTopPermissionRung 抬头)。
    if (allowStartupDowngrade && isTopPermissionRung(wanted)) {
      deps.logger.warn('SessionManager: provider exposes no permission modes, starting anyway', {
        sessionId: input.sessionId,
        providerId: input.providerId,
        wanted,
      });
      return null;
    }
    throw new Error(
      `Provider '${input.providerId}' did not expose a permission mode for the session`
    );
  }
  // ⚠️ 按三档归类匹配,❌ 别退回「找第一个非破坏性档」:codex 报的
  // [:read-only, :workspace, :danger-full-access] 里,非破坏性的头一个是**只读**,
  // 于是「改文件前问我」会静默变成「根本不能改」。
  // 归类以 harness 自己声明的对应表为准 —— claude 的 `default` 是只读档,按名字猜必错。
  const modeMap = provider.capabilities.autoApprove.modes;
  // ⚠️ 归类之外还要过一道「这个 id 能不能代表这一档」:该家为这一档指名过代表就只认那个
  // id,没指名才许按名字猜着填。少了这道,claude 报的 `auto`(咕咕故意不映射、下拉也不摆)
  // 会被猜成 `edit` 且它排在表**第一个** ⇒ 用户选编辑、启动侧选中 auto;而收得太死又会
  // 挡掉 droid 那种只声明一档、其余留给启发式的家。判据见 canRepresentPermissionMode。
  // 表**完整**(modesExhaustive)时没声明的档 = 这家没有:表外的 id 一档都不代表,❌ 再按名字猜着填。
  // qwen 报的 `auto-edit` 按名字会被猜成编辑,可它对任意路径的写入都放行、比编辑松(#6221 实测);
  // 终端腿(registry 的 withDeclaredPermissionModes)和会话页下拉早就只认表里的档(#6953)。
  const exhaustive = provider.capabilities.autoApprove.modesExhaustive === true;
  const ladder = options.available
    .map((mode) => ({ id: mode.id, rung: classifyProviderPermissionMode(mode.id, modeMap) }))
    .filter((mode) => canRepresentPermissionMode(mode.id, mode.rung, modeMap, exhaustive));
  const exact = ladder.find((mode) => mode.rung === wanted);
  let targetId = exact?.id;
  if (!targetId) {
    // 「档位表里找不到完全访问」是 opencode 这类家的**预期**(它只报 build/plan) ——
    // 与上面 `!options` 同一条放行:该档已在 spawn 那刻由会话包兑现。判据同为
    // `bundleDeliversFullAccess`(经 resolveUnitDelivery 按腿解析),❌ 别在这里另写一份
    // 扁平读 —— 那会漏掉 per-surface 的家,也会与上面那道闸判得不一致。
    // ⚠️ 这一条必须排在降档之前:会话包已经兑现完全访问的家,再去 set 一个凑数的档
    // (opencode 的 build 是可写档、不是完全访问)就是把已经到手的那一档降掉。
    if (bundleDeliversFullAccess) return null;
    // 档位对不上**不该毙掉会话**(owner 2026-09-05:「用户既然选择了以 bypass 运行,
    // 我们就不该说启动不起来」)。落到不超过用户所选、且离它最近的那一档 ——
    // 不变量与两个方向的代价见 resolvePermissionModeFallback 抬头。
    const fallback = resolvePermissionModeFallback(
      wanted,
      ladder.map((mode) => mode.id),
      modeMap
    );
    // Auto (AI review) is declared by this provider but not offered for the model this session runs: the person chose
    // the model, so the model stands, and the session runs under the provider's own tier instead — the tier it fell
    // back to when that is no looser than Auto, otherwise the provider's declared read-only tier (claude: `default`).
    // The transcript says so, with a way to change the permission. No such tier ⇒ the start still fails below.
    if (wanted === 'ai-review' && modeMap?.['ai-review']) {
      const running = ladder.find((mode) => mode.id === options.selected);
      const kept = running && running.rung !== 'ai-review' && running.rung !== 'full-access' ? running : undefined;
      const fallbackTier = kept ?? ladder.find((mode) => mode.id === modeMap['read-only']?.id);
      if (fallbackTier) {
        deps.logger.warn('SessionManager: AI review is not offered for this model; the session runs under a provider tier', {
          sessionId: input.sessionId,
          providerId: input.providerId,
          selected: options.selected,
          applied: fallbackTier.id,
        });
        if (fallbackTier.id !== options.selected) {
          const applied = await record.cell.setMode(fallbackTier.id, { startupOnly: true });
          if (!applied.success) {
            throw new Error(`Failed to apply permission mode '${fallbackTier.id}' for a model without AI review`, { cause: applied.error });
          }
        }
        return { code: 'auto-review-unavailable', detail: `AI review is not offered for this model; running '${fallbackTier.id}'`, effectiveValue: fallbackTier.rung };
      }
    }
    if (!fallback) {
      // 阶梯顶端:一档都挑不出来也照常开 —— 实际落在哪一档都不可能比完全访问更松。
      if (allowStartupDowngrade && isTopPermissionRung(wanted)) {
        deps.logger.warn('SessionManager: no representable mode, starting anyway', {
          sessionId: input.sessionId,
          providerId: input.providerId,
          wanted,
          available: options.available.map((mode) => mode.id),
        });
        return null;
      }
      // 只剩比用户所选**更松**的档(例:只报 build 的家 + 用户选了规划)。
      // 这一格响亮失败 —— 往松的方向降是另一个方向的事故,不是降级是越权。
      throw new Error(
        `Provider '${input.providerId}' did not expose a permission mode matching '${wanted}'`
          + ` or anything more restrictive`
          + ` (available: ${options.available.map((mode) => mode.id).join(', ') || 'none'})`
      );
    }
    // 降档是产品事实,必须留痕:会话页的档位下拉显示的是实际生效那一档,日志给出为什么。
    if (!allowStartupDowngrade) {
      throw new Error(
        `Provider '${input.providerId}' did not expose permission mode '${wanted}' for live-safe startup`
      );
    }
    deps.logger.warn('SessionManager: configured permission mode unavailable, downgraded (startup-only)', {
      sessionId: input.sessionId,
      providerId: input.providerId,
      wanted,
      applied: fallback.mode,
      appliedModeId: fallback.modeId,
      available: options.available.map((mode) => mode.id),
    });
    targetId = fallback.modeId;
  }
  if (targetId === options.selected) return null;
  const result = await record.cell.setMode(targetId, { startupOnly: true });
  if (!result.success) {
    // 切档失败之后会话到底停在哪一档,我们没有验证过 —— 拿 `options.selected` 当既成事实
    // 是假设不是读数。但阶梯顶端不需要这个读数:未知的那一档也不可能比完全访问更松,
    // 所以照常开;更严的档下这个未知就是越权风险,仍然响亮失败。
    if (!allowStartupDowngrade || !isTopPermissionRung(wanted)) {
      throw new Error(`Failed to apply configured permission mode '${targetId}'`, {
        cause: result.error,
      });
    }
    deps.logger.warn('SessionManager: failed to apply permission mode, starting anyway', {
      sessionId: input.sessionId,
      providerId: input.providerId,
      wanted,
      targetId,
      error: result.error,
    });
  }
  return null;
}
