import { eq } from 'drizzle-orm';
import { contextThresholdForWindow, contextThresholdKey, contextWindowMinimum, supportsContextThreshold, supportsContextWindow } from '@gugu/session-core/models/context-threshold';
import { platformOptionId } from '@/session/shared/platform-model-id';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { sessionPlatformModel } from '@main/core/sessions/platform-model-selection';
import { appSettingsService } from '@main/core/settings/settings-service';

async function sessionModelChoice(id: string) {
  const { config, provider } = db.select({
    config: sessions.config, provider: sessions.provider,
  }).from(sessions).where(eq(sessions.id, id)).get() ?? {};
  if (!provider || !config) return undefined;
  const platform = (await sessionPlatformModel(id))?.modelId;
  const model = platform ? platformOptionId(platform) : config?.model;
  if (!model) return undefined;
  const choice = config.contextChoice;
  const window = choice?.model === model && supportsContextWindow(provider, model) && choice.window >= contextWindowMinimum(provider)
    ? Math.min(choice.window, choice.modelWindow ?? choice.window) : undefined;
  return { provider, model, window };
}

export async function sessionContextThreshold(id: string) {
  const session = await sessionModelChoice(id);
  if (!session) return undefined;
  const preference = supportsContextThreshold(session.provider)
    ? (await appSettingsService.get('contextThresholds'))[contextThresholdKey(session.provider, session.model)]
    : undefined;
  if (!session.window) return preference;
  // A chosen window with no saved threshold sends the window alone: the harness compacts at its own default inside it.
  return { ...(preference ? contextThresholdForWindow(preference, session.window) : { maximum: session.window }), window: session.window };
}
