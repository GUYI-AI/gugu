import semver from 'semver';

/**
 * 一个 surface 的运行时兼容性声明。
 *
 * 只有 floor 一种形态 —— ❌ 不提供「恰好等于某个 patch 版本」的档。曾经有过（`exact-version`
 * 钉死 opencode `1.18.18`），它把「我们只测过这一版」编码成了「只有这一版能用」：装 `1.18.16`
 * 的用户读不出模型清单，装 `1.18.19` 的**同样**被拒。upstream 两三天发一个 patch，这种闸每
 * 发一次版就把全体用户锁在门外一次，是一条注定过期的护栏。
 *
 * floor 的语义是「低于此版本已知不可用」，因此它只该在拿到「某版本确实坏了」的证据时上移；
 * ❌ 不因为「我们只在某版本上测过」就把 floor 抬到那一版。
 */
export type SessionRuntimeCompatibility =
  | {
      kind: 'semver-supported-floor';
      supportedFloor: string;
      /**
       * First version this harness's integration does not support (a later major that changed its storage or flags).
       * A version read at or above it is refused like one below the floor, with `unsupportedHintKey` as the remedy.
       * The key names a message of the renderer's session catalog (as `acp.startup.noticeKey` does): plugins have no
       * catalog, and a sentence written here would show in one language whatever the person's UI language is.
       */
      unsupportedFrom?: string;
      /** Session-catalog key of what to do instead, shown when the version is at or above `unsupportedFrom`. */
      unsupportedHintKey?: string;
      versionArgs: readonly string[];
      /** Probe the harness itself (the default) or the interpreter that launches it. */
      runtime?: 'harness' | 'node';
    }
  | {
      kind: 'semver-supported-ranges';
      supportedRanges: readonly string[];
      versionArgs: readonly string[];
      /** Probe the harness itself (the default) or the interpreter that launches it. */
      runtime?: 'harness' | 'node';
    };

/**
 * 插件声明的 floor 是否可接受。
 *
 * 允许 declared **高于** required —— 插件拿到「某个更高的版本以下确实坏了」的证据时，能自己
 * 上移下界，不必回头改这里的结构常量。❌ 不允许更低：那等于插件单方面放宽核心的已知下界。
 */
export function matchesRuntimeCompatibility(
  declared: SessionRuntimeCompatibility | SessionRuntimeCompatibility[],
  required: SessionRuntimeCompatibility,
): boolean {
  if (Array.isArray(declared)) return declared.some((entry) => matchesRuntimeCompatibility(entry, required));
  if (declared.kind !== required.kind) return false;
  if (declared.runtime !== required.runtime) return false;
  if (declared.versionArgs.length !== required.versionArgs.length
    || !declared.versionArgs.every((arg, index) => arg === required.versionArgs[index])) {
    return false;
  }
  if (declared.kind === 'semver-supported-floor' && required.kind === 'semver-supported-floor') {
    return semver.valid(declared.supportedFloor) !== null
      && semver.gte(declared.supportedFloor, required.supportedFloor);
  }
  if (declared.kind === 'semver-supported-ranges' && required.kind === 'semver-supported-ranges') {
    return declared.supportedRanges.length === required.supportedRanges.length
      && declared.supportedRanges.every((range, index) => range === required.supportedRanges[index]);
  }
  return false;
}
