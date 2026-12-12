import { sessionPlatformModel } from './platform-model-selection'

/** A model as a session record holds it: the billing path and its id. */
export type RecordedModel = { source: 'platform' | 'own'; modelId: string | null }

/** The model a session record holds now: the platform record wins, else `config.model` (null = the harness default). */
export async function recordedModelOf(sessionId: string, config: { model?: string | null }): Promise<RecordedModel> {
  const platform = await sessionPlatformModel(sessionId)
  if (platform) return { source: 'platform', modelId: platform.modelId }
  return { source: 'own', modelId: config.model?.trim() || null }
}

/**
 * The reasoning level a session record keeps after a model choice is written.
 *
 * A recorded level belongs to the model it was set on. A choice that names a level records that level (null drops it).
 * A choice that moves to another model without naming one drops the old level: the renderer names a level whenever the
 * new model offers one the person picked (gugu-dev#1579), so an unnamed level means the new model has none to take.
 * Keeping the old one would send it at the next start to a model without it, and an engine that refuses it fails the
 * start. A choice that keeps the model (a context choice restart) keeps the level.
 */
export function effortAfterModelChoice(input: {
  current: string | null | undefined
  effort: string | null | undefined
  before: RecordedModel
  after: RecordedModel | null
}): string | undefined {
  if (input.effort !== undefined) return input.effort?.trim() || undefined
  const moved = input.after !== null
    && (input.after.source !== input.before.source || input.after.modelId !== input.before.modelId)
  return moved ? undefined : input.current?.trim() || undefined
}
