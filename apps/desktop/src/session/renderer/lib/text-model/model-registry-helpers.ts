/** An edit is in the recovery buffer this long after it, however much is typed next: the app can go without closing its files. */
export const BUFFER_KEEP_DELAY_MS = 500;

export function diffKey(originalUri: string, modifiedUri: string): string {
  return `${originalUri}::${modifiedUri}`;
}

/**
 * @@@one-file-two-spellings (#5903) —— 「这条盘上的变更是不是这个模型的文件」只在
 * `findDiskUris` 这一处判定,而它的两个输入天生拼法不同:
 *   · 文件监听喂进来的是**原生分隔符**的绝对路径(Windows 上是 `D:\\a\\b.svg`);
 *   · 模型的 `filePath` 是**打开它的那条路**给的拼法 —— 聊天里的文件链接带来的是 `D:/a/b.svg`。
 * 直接字符串比就永远不相等,于是改了盘上的文件、面板一直显示旧的,关掉重开也没用
 * (#5903 在 chole 实测:watcher 报 `D:\\…\\pelican.svg`,注册表里是 `D:/…/pelican.svg`,`hit=0`)。
 *
 * ⇒ 比之前先把分隔符归一。❌ 不在注册时改写 `entry.filePath` —— 那个值还要原样回传给主进程去读文件,
 * 改写它等于让「读哪个文件」跟着「怎么比」一起漂。模型身份本来就与拼法无关:`buildModelUri`
 * 已经把分隔符归一进 URI,所以同一个文件不同拼法本来就共用同一个 entry。
 */
export function samePathKey(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}
