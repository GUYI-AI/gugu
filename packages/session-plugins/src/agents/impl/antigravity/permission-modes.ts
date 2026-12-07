import type { ProviderPermissionModeMap } from '@gugu/session-core/acp/models/permissions';

/**
 * Antigravity(`agy acp` 1.5.25)—— `session/new` 自报 `default` / `accept-edits` / `plan`(gateway 模式,无 Google 登录)。
 *
 * · `read-only` 取 `default` —— 每一步动手都先问。只在聊天面板腿:终端腿的 `--mode` 只认 accept-edits / auto / plan,
 *   `--mode default` 只打一行 warning 就照常起(落到用户自己存的档);shell 另由 toolPermission 管 ⇒ 终端腿兑现不了只读。
 * · `edit` 取 `accept-edits`(终端腿 `--mode accept-edits`)。
 * · `full-access`:agy 没有这一档的 mode id,只有启动参数 `--dangerously-skip-permissions`(终端腿,index.ts)。
 */
export const ANTIGRAVITY_PERMISSION_MODES = {
  'read-only': { id: 'default', legs: ['acp'] },
  edit: { id: 'accept-edits' },
  'full-access': { id: 'dangerously-skip-permissions', legs: ['tui'] },
} satisfies ProviderPermissionModeMap;
