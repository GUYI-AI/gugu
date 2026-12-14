
/**
 * 路径只留末两级：一行里排得下、又足够认出是哪个仓；完整路径在 title 与右侧预览里。
 * 路径本身是原始数据，逐字保留；只有「压根没有路径」时才落到调用方传进来的本地化兜底标签。
 */
export function shortenPath(path: string | null, unknownLabel: string): string {
  if (!path) return unknownLabel;
  // A backslash is a valid filename character on POSIX. Normalize only Windows drive and UNC paths for display.
  const display = /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replaceAll('\\', '/') : path;
  const segments = display.split('/').filter(Boolean);
  if (segments.length <= 2) return path;
  return `…/${segments.slice(-2).join('/')}`;
}
