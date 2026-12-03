import { eq } from 'drizzle-orm';
import { contextThresholdForWindow, contextThresholdKey, contextThresholdMinimum, supportsContextThreshold } from '@gugu/session-core/models/context-threshold';
import { platformOptionId } from '@/session/shared/platform-model-id';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { sessionPlatformModel } from '@main/core/sessions/platform-model-selection';
import { appSettingsService } from '@main/core/settings/settings-service';

async function sessionModelChoice(id: string) {
  const { config, provider } = db.select({
    config: sessions.config, provider: sessions.provider,
  }).from(sessions).where(eq(sessions.id, id)).get() ?? {};
  if (!provider || !supportsContextThreshold(provider)) return undefined;
  const platform = (await sessionPlatformModel(id))?.modelId;
  const model = platform ? platformOptionId(platform) : config?.model;
  if (!model) return undefined;
  const choice = config?.contextChoice;
  return { provider, model, window: choice?.model === model && choice.window > contextThresholdMinimum(provider) ? choice.window : undefined };
}

export async function sessionContextThreshold(id: string) {
  const session = await sessionModelChoice(id);
  if (!session) return undefined;
  const thresholds = await appSettingsService.get('contextThresholds');
  const preference = thresholds[contextThresholdKey(session.provider, session.model)];
  if (!session.window) return preference;
  // A chosen window with no saved threshold sends the window alone: the harness compacts at its own default inside it.
  return { ...(preference ? contextThresholdForWindow(preference, session.window) : { maximum: session.window }), window: session.window };
}
