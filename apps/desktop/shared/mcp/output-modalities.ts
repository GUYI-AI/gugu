/**
 * What a model makes: OpenRouter's categories (GET /api/v1/models `output_modalities`), all of them, so
 * `session_list_models` and model-access's catalog speak the same words. A category nothing offered here makes yet
 * lists nothing; it is not refused.
 */
export const OUTPUT_MODALITIES = ['text', 'image', 'video', 'audio', 'speech', 'transcription', 'embeddings', 'rerank', 'decisions'] as const
export type OutputModality = typeof OUTPUT_MODALITIES[number]

/** One modality, a comma list, or `all`; left out, text. A word outside the list is refused, naming the list. */
export function parseOutputModalities(value: string | undefined): OutputModality[] {
  if (value === undefined) return ['text']
  if (value.trim() === 'all') return [...OUTPUT_MODALITIES]
  const named = value.split(',').map((part) => part.trim())
  if (!named.every((part) => (OUTPUT_MODALITIES as readonly string[]).includes(part))) {
    throw new Error(`output_modalities must be all, or a comma list of: ${OUTPUT_MODALITIES.join(', ')}`)
  }
  return OUTPUT_MODALITIES.filter((modality) => named.includes(modality))
}
