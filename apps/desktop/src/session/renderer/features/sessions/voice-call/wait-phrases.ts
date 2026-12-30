import type { SessionTranslate } from '@renderer/localization/use-session-messages'

// Match specific actions before broad categories, for example drawing an image from a file.
const taskPatterns = {
  image: /画(?:一下|个|一张|一幅|图|.*(?:图|插画))|(?:绘制|生成|画出|做|制作|创作).{0,12}(?:图片|图像|插画|海报|示意图|流程图|一张图)|\b(?:draw|illustrate|generate\s+(?:an?\s+)?image|create\s+(?:an?\s+)?illustration)\b/iu,
  command: /(?:运行|执行).{0,10}(?:命令|脚本|测试|程序)|终端|命令行|重启|构建|\b(?:shell|npm|pnpm|build|run\s+(?:the\s+)?(?:command|tests?))\b/iu,
  code: /代码|函数|修复|重构|编程|\b(?:code|refactor|bug|typescript|javascript|python)\b/iu,
  files: /文件|目录|文件夹|\b(?:files?|folder|directory)\b/iu,
  research: /查|搜索|搜一下|资料|天气|新闻|\b(?:weather|search|research|look\s+up)\b/iu,
}

type TaskKind = keyof typeof taskPatterns | 'general'

export function createWaitPhrasePicker(translate: SessionTranslate) {
  const previous: Partial<Record<TaskKind, 0 | 1>> = {}
  return (task: string): string => {
    const kind: TaskKind = (Object.keys(taskPatterns) as (keyof typeof taskPatterns)[])
      .find(candidate => taskPatterns[candidate].test(task)) ?? 'general'
    const last = previous[kind]
    const index = last === undefined ? (Math.random() < 0.5 ? 0 : 1) : (last === 0 ? 1 : 0)
    previous[kind] = index
    return translate(`voice.call.wait.${kind}.${index}`)
  }
}
