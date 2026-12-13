import type { ProviderPermissionModeMap } from '@gugu/session-core/acp/models/permissions';

/**
 * Antigravity(`agy acp` 1.5.25)—— `session/new` 自报 `default` / `accept-edits` / `plan`(gateway 模式,无 Google 登录);
 * Google 登录时另报 `auto`(changelog 1.5.4「auto mode in agy acp」)。
 *
 * · `read-only` 取 `default` —— 每一步动手都先问。只在聊天面板腿:终端腿的 `--mode` 只认 accept-edits / auto / plan,
 *   `--mode default` 只打一行 warning 就照常起(落到用户自己存的档);shell 另由 toolPermission 管 ⇒ 终端腿兑现不了只读。
 * · `edit` 取 `accept-edits`(终端腿 `--mode accept-edits`)。
 * · `ai-review`(自动模式)取 `auto`:agy 自己判哪些操作要问。只在模型目录探针报了 `auto` 时可选,没报时这一行灰着
 *   (与别家同一个 buildSessionPermissionOptions);只走自己的账号(API key 网关不报它),只在聊天面板腿(终端腿没接 `--mode auto`)。
 * · `full-access`:agy 没有这一档的 mode id,只有启动参数 `--dangerously-skip-permissions`(changelog 1.5.2:不再询问,
 *   denylist 里的命令仍挡)⇒ `atLaunch`:两条腿都在起进程时带上(聊天面板腿见 session-bundle 的 `launchArgs`,终端腿见
 *   index.ts),会话里进出这一档 = 带新档重起并续上会话;这一档里 agy 自己放行,它仍发来的询问(`interaction_*`)由人答。
 */
export const ANTIGRAVITY_PERMISSION_MODES = {
  'read-only': { id: 'default', legs: ['acp'] },
  // The terminal leg has no Ask mode, so Accept edits stays: without it that leg would offer only Full access.
  edit: { id: 'accept-edits' },
  'full-access': { id: 'dangerously-skip-permissions', atLaunch: true },
} satisfies ProviderPermissionModeMap;
