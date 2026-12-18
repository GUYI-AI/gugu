import { sessionPlatformModel } from './platform-model-selection'

/** A model as a session record holds it: the billing path and its id. */
type RecordedModel = { source: 'platform' | 'own'; modelId: string | null }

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
 * A switch without a confirmed level drops the old setting. On a live switch the model is acknowledged first,
 * and the chosen level is recorded separately once the provider accepts it. Carrying the old setting into the next
 * start can make it fail. Restarting the same model for a context change keeps its level.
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

/** Apply the choice to a copy of the session config before writing it. Platform ids live in the platform record. */
export async function applyModelChoiceToConfig(
  sessionId: string,
  config: { model?: string; effort?: string },
  choice: { model?: string | null; modelSource?: RecordedModel['source']; effort?: string | null; resetModel?: boolean },
): Promise<void> {
  const modelId = choice.model?.trim()
  const after = modelId && choice.modelSource ? { source: choice.modelSource, modelId } : null
  const effort = effortAfterModelChoice({
    current: config.effort,
    effort: choice.resetModel ? null : choice.effort,
    before: await recordedModelOf(sessionId, config),
    after,
  })
  if (choice.resetModel || after?.source === 'platform') delete config.model
  else if (after) config.model = after.modelId
  if (effort) config.effort = effort
  else delete config.effort
}
