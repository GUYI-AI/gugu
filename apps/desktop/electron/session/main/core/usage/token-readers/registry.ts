import { antigravityTokenReader } from './antigravity';
import { claudeTokenReader } from './claude';
import { codexTokenReader } from './codex';
import { opencodeTokenReader } from './opencode';
import type { TokenLogReader } from './types';

/**
 * 有 token 读取器的引擎(与 `TOKEN_USAGE_ENGINES` 一一对应)。不在这里的引擎 token 记 0。
 * 加一家:在本目录加一个实现 TokenLogReader 的文件,引擎名加进 `TOKEN_USAGE_ENGINES`,登记进这张表。
 */
export const TOKEN_LOG_READERS: readonly TokenLogReader[] = [claudeTokenReader, codexTokenReader, opencodeTokenReader, antigravityTokenReader];
