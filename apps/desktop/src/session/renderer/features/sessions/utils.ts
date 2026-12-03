import type { PushError } from '@gugu/session-core/git';
import type { useSessionMessages } from '@renderer/localization/use-session-messages';

type PushLikeError = PushError | { type: string; message?: string };

/**
 * 这几个 formatter 把**已知 git 错误**的稳定语义映射成用户能读的一句话，所以它们需要一份
 * translator。它们保持纯函数：由调用方（React 组件 / 持有 translator 的 store）传进来，
 * 不在这里读全局 locale。未匹配到已知形态时原样返回底层 message —— 那是诊断数据，不改写。
 */
type Translate = ReturnType<typeof useSessionMessages>['translate'];

// `formatErrorType`（只取 `error.type`）已删：它把 `git_error` / `not-repository` 这类内部标签
// 当作用户文案的 `{detail}` 端出去，同时把 stderr 整个丢掉。失败原因现在走 `./vcs-failure.ts`。

export function splitPath(filePath: string) {
  const parts = filePath.split('/');
  const filename = parts.pop() || filePath;
  const directory = parts.length > 0 ? parts.join('/') : '';
  return { filename, directory };
}

export function formatPushErrorDetail(error: PushLikeError, translate: Translate): string {
  const message = 'message' in error ? (error.message ?? error.type) : error.type;
  const normalized = message.toLowerCase();

  if (
    normalized.includes('github.com') &&
    (normalized.includes('repository not found') ||
      (normalized.includes('fatal: repository') && normalized.includes('not found')) ||
      normalized.includes('not found'))
  ) {
    return translate('git.githubRepositoryAccess');
  }

  if (
    normalized.includes('github.com') &&
    (normalized.includes('could not read username') ||
      normalized.includes('terminal prompts disabled') ||
      normalized.includes('authentication failed') ||
      normalized.includes('permission denied'))
  ) {
    return translate('git.githubAuthentication');
  }

  return message;
}
