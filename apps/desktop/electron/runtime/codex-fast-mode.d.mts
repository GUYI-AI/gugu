// codex-fast-mode.mjs 的类型面(与 codex-fork-handoff.d.mts 同理)。

interface CodexTieredModel {
  readonly serviceTiers?: ReadonlyArray<{ readonly id: string; readonly name?: string }>
}

export declare function codexFastTier(model: CodexTieredModel | null | undefined): string | null

export declare function codexFastConfigOptions(
  model: CodexTieredModel | null | undefined,
  enabled: boolean,
): Array<Record<string, unknown>>

export declare function codexTierForTurn(
  model: CodexTieredModel | null | undefined,
  enabled: boolean,
  openedTier: string | null | undefined,
): string
