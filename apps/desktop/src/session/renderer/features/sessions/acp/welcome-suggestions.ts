import { useMemo } from 'react';
import { usePromptLibrary } from '@renderer/features/library/prompts/use-prompt-library';
import type { ThreadSuggestion } from '@renderer/lib/ui/assistant-ui/thread-welcome';

/** 空态最多摆几个建议芯片 —— 再多就成了一堵墙,而空态要的是「开个头」。 */
const WELCOME_SUGGESTION_LIMIT = 3;

/**
 * 空态建议芯片的内容来自**用户自己的提示词库** —— 不是编出来的占位文案。库为空时是空数组,ThreadWelcome 不画建议区;
 * 库还在读时是 undefined(不知道 ≠ 没有),空态等它读到再整块画出来。「在读」就是库自己的 isLoading:没有账号、读失败都算
 * 知道了 —— 没有建议,❌ 一直等(那样连欢迎语都看不见)。
 */
export function useWelcomeSuggestions(): ThreadSuggestion[] | undefined {
  const { value, isLoading } = usePromptLibrary();
  return useMemo(
    () => isLoading ? undefined : value.slice(0, WELCOME_SUGGESTION_LIMIT).map(({ id, title, prompt }) => ({ id, title, prompt })),
    [value, isLoading]
  );
}
