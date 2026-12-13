import z from 'zod';

/**
 * 出处必须落到一个**可复核的坐标**上,而不是一句说辞。
 *
 * 只接受两种形态:
 * - URL —— 官方文档 / 键位表 / 上游源码页(要求带点的主机名,`https://x` 这种占位不算);
 * - `owner/repo@<sha>` —— 上游源码的某一次提交,7–40 位 hex。
 *
 * 为什么必须机器判而不是靠 review:`evidence: z.string().min(1)` 只挡得住空串,挡不住
 * 「实测」「应该是」「同 claude」—— 这三种写法在评审里都读得过去,却在半年后上游改了键位时
 * **无从复核**。而键位填错的代价是往 pty 写错字节:杀掉用户正在跑的会话,界面上还报「已暂停」。
 *
 * ⚠️ 它判的是「有没有坐标」,判不了坐标是不是真的 —— 编一个 URL 照样过。这条闸的作用是把
 * 「懒得取证」和「取了证」分开,不是替人核对。❌ 别因为它挡不住伪造就把它放宽。
 */
export const EVIDENCE_CITATION_PATTERN =
  /(?:https?:\/\/[^\s/]+\.[^\s/]+\S*)|(?:[\w.-]+\/[\w.-]+@[0-9a-f]{7,40}\b)/;

/** 这条出处串里有没有可复核的坐标(URL 或 `owner/repo@sha`)。 */
export function hasCitedEvidence(evidence: string): boolean {
  return EVIDENCE_CITATION_PATTERN.test(evidence);
}

/** 带可复核坐标的出处串(见 `hasCitedEvidence`);声明会话级通道的各格共用。 */
export const citedEvidenceSchema = (label: string) =>
  z.string().min(1).refine(hasCitedEvidence, {
    message: `${label} evidence must cite a checkable source: a URL, or owner/repo@<sha>.`,
  });
