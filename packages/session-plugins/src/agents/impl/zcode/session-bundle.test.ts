import { describe, expect, it } from 'vitest';
import { zcodePlatformEnv } from './session-bundle';

describe('ZCode platform session environment', () => {
  it('names both the provider and the model, which the bridge needs to pin a new session', () => {
    const env = zcodePlatformEnv({
      dialect: 'zcode-provider-table',
      model: 'glm-5.3-flash',
      platformProvider: { apiKey: 'token', baseUrl: 'http://127.0.0.1:1/v1' },
    });
    expect(env).toMatchObject({ ZCODE_PROVIDER: 'gugu-platform', ZCODE_MODEL: 'glm-5.3-flash' });
  });
});
