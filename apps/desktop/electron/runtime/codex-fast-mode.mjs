/** Fast comes from the current model's live catalog, never a model-name allowlist. */
export function codexFastTier(model) {
  return model?.serviceTiers?.find((tier) => tier && typeof tier.id === 'string'
    && (tier.id === 'priority' || tier.id === 'fast' || tier.name === 'Fast'))?.id ?? null
}

export function codexFastConfigOptions(model, enabled) {
  if (!codexFastTier(model)) return []
  return [{
    configId: 'fast', name: 'Fast', category: 'model_config', type: 'select',
    currentValue: enabled ? 'on' : 'off',
    options: [{ value: 'off', name: 'Off' }, { value: 'on', name: 'On' }],
  }]
}

/** The Fast switch decides Fast; any other tier the thread opened with (the person's configured `flex`) is kept. */
export function codexTierForTurn(model, enabled, openedTier) {
  const fast = codexFastTier(model)
  if (enabled) return fast ?? 'default'
  return openedTier && ![fast, 'priority', 'fast'].includes(openedTier) ? openedTier : 'default'
}
