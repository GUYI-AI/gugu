import { claudeTokenReader } from './claude';
import { codexTokenReader } from './codex';
import { antigravityTokenReader } from './antigravity';
import type { SnapshotReader, TokenLogReader } from './types';

/**
 * 有 token 读取器的引擎。OpenCode 用 ACP 回执,见 opencode-receipts.ts。
 * 加一家:在本目录加一个实现 TokenLogReader 的文件,登记进这张表。
 */
export const TOKEN_LOG_READERS: readonly (TokenLogReader | SnapshotReader)[] = [claudeTokenReader, codexTokenReader, antigravityTokenReader];

