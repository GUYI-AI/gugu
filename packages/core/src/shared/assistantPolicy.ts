/**
 * #7199 个人助理(已退役,gugu-dev#1708)的家在哪:住云上,或住人自己的电脑上(`<咕咕目录>/assistant`)。
 * 还读这些路径的只有它的面板与文件页;目录本身是人的数据,❌ 改名(记忆夹按工作目录名记)。
 *
 * 只放字符串与纯函数(客户端主进程与渲染层都会 import),❌ 碰 node / electron。
 */
/** 运行位置:按需伸缩的云端 / 已连接的本机。 */
export type AssistantHomeKind = 'cloud' | 'computer'

/** 这台是不是云电脑看身份(`GUGU_CLOUD_COMPUTER`),❌ 看启动方式:人自己的 Linux server 也是 server 模式,它上面的助理按「本机」布局住在工作目录里。 */
export function assistantHomeKind(env: Readonly<Record<string, string | undefined>>): AssistantHomeKind {
  return env.GUGU_CLOUD_COMPUTER === '1' ? 'cloud' : 'computer'
}

/** Claude Code 给一个工作目录起的目录名(`/home/wuying` → `-home-wuying`):非字母数字一律换成 `-`。 */
export function claudeProjectDirName(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-')
}

function join(dir: string, name: string): string {
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`
}

/** 人放给助理看的资料放在这一夹(「添加与你有关的文件」)。 */
export const ASSISTANT_RESOURCES_DIR_NAME = '给助理的资料'

/**
 * 住电脑时它的工作目录在咕咕自己的目录里(`<咕咕目录>/assistant`)。❌ 用中文名:Claude Code 的记忆夹按目录名「非字母数字换成 -」
 * 起名,人电脑上任何一个同样长短的中文目录(`~/文档` 与 `~/助理`)都会撞进同一个记忆夹。
 */
export const ASSISTANT_COMPUTER_WORKDIR_NAME = 'assistant'

export type AssistantHomePaths = {
  /** 它每次开工读的说明(宿主维护的那段 + 人写的性格)。 */
  instructions: string
  /** 读写它记忆用的那个目录。 */
  memoryDir: string
  /** Claude Code 自己认的记忆夹(`~/.claude/projects/<目录名>/memory`)。住电脑时它是指向 memoryDir 的链接(见 assistantHomePaths)。 */
  claudeMemoryDir: string
  memoryIndex: string
  skillsDir: string
  /** Claude Code 的设置(禁用的工具)。 */
  settings: string
  resourcesDir: string
}

/**
 * 它家里那几样在哪:
 * - 云上:那台整台都是它的,说明 / 技能 / 设置都在 `~/.claude`(管家写的就是这几处),记忆在 Claude Code 按工作目录记的那一夹,资料夹在主目录;
 * - 本机:`~/.claude` 是个人 Claude Code 的配置(每个会话都读),❌ 往里写 —— 助理配置都在它的工作目录里:
 *   说明、技能、设置是 Claude Code 的项目级那几样(CLAUDE.md、.claude/skills、.claude/settings.json),记忆在 `.claude/memory`,
 *   Claude Code 认的那一夹(`~/.claude/projects/<目录名>/memory`)链到这里。整个家一个目录:读写 / 删除都落在它的工作区里
 *   (工作区之外的删、改名、分块上传会被拦),搬家也只拷这一个目录。
 */
export function assistantHomePaths(home: string, workdir: string, kind: AssistantHomeKind): AssistantHomePaths {
  const claude = join(home, '.claude')
  const claudeMemoryDir = join(join(join(claude, 'projects'), claudeProjectDirName(workdir)), 'memory')
  const base = kind === 'cloud' ? claude : join(workdir, '.claude')
  const memoryDir = kind === 'cloud' ? claudeMemoryDir : join(base, 'memory')
  return {
    instructions: kind === 'cloud' ? join(claude, 'CLAUDE.md') : join(workdir, 'CLAUDE.md'),
    memoryDir,
    claudeMemoryDir,
    memoryIndex: join(memoryDir, 'MEMORY.md'),
    skillsDir: join(base, 'skills'),
    settings: join(base, 'settings.json'),
    resourcesDir: join(kind === 'cloud' ? home : workdir, ASSISTANT_RESOURCES_DIR_NAME),
  }
}
