import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { CONVERTED_CONNECTION_ENV, PLATFORM_MODELS_ENV, codexModelCatalog, writeCodexModelCatalog } from './codex-model-catalog.mjs';

const bundled = [
  { slug: 'gpt-6-luna', tool_mode: 'code_mode_only', use_responses_lite: true, apply_patch_tool_type: 'freeform' },
  { slug: 'gpt-5.5', tool_mode: null, use_responses_lite: false },
];
const readBundled = async () => JSON.stringify({ models: bundled });
const facts = JSON.stringify([
  { id: 'gpt-6-luna', displayName: 'Luna', contextWindow: null, efforts: [] },
  { id: 'glm-5', displayName: 'GLM', contextWindow: 100_000, efforts: [] },
]);

async function written(env: Record<string, string>): Promise<Array<Record<string, unknown>> | null> {
  const catalog = await writeCodexModelCatalog(env, readBundled);
  try {
    if (!catalog.args.length) return null;
    const file = JSON.parse(catalog.args[1]!.slice('model_catalog_json='.length)) as string;
    return (JSON.parse(await readFile(file, 'utf8')) as { models: Array<Record<string, unknown>> }).models;
  } finally {
    catalog.dispose();
  }
}

describe('a connection through the format converter', () => {
  it('turns responses-lite off and keeps everything else of each model', async () => {
    const env = { [PLATFORM_MODELS_ENV]: facts };
    const direct = (await written(env))!;
    const converted = (await written({ ...env, [CONVERTED_CONNECTION_ENV]: '1' }))!;
    expect(direct[0]).toMatchObject({ slug: 'gpt-6-luna', use_responses_lite: true });
    expect(converted).toEqual(direct.map((model) => ({ ...model, use_responses_lite: false })));
  });

  it('rewrites the whole bundled catalog when the connection names no model', async () => {
    expect(await written({ [CONVERTED_CONNECTION_ENV]: '1' }))
      .toEqual(bundled.map((model) => ({ ...model, use_responses_lite: false })));
  });

  it('writes nothing for a connection Codex reaches directly that declares no model facts', async () => {
    expect(await written({})).toBeNull();
  });
});

describe('Persistent on a model codex already knows', () => {
  const ladder = [{ effort: 'low', description: 'low' }, { effort: 'high', description: 'high' }];
  const listed = (efforts: string[]) =>
    codexModelCatalog([{ id: 'gpt-5.5-relay', displayName: 'relay', contextWindow: null, efforts }],
      [{ slug: 'gpt-5.5', supported_reasoning_levels: ladder }])
      .models[0]!.supported_reasoning_levels.map((level: { effort: string }) => level.effort);

  it('is added when declared, so codex accepts the change to it', () => {
    expect(listed(['high', 'persistent'])).toEqual(['low', 'high', 'persistent']);
  });

  it('is the only level added: codex 0.136.0 does not start on a ladder naming `max`', () => {
    expect(listed(['high', 'max'])).toEqual(['low', 'high']);
    expect(listed([])).toEqual(['low', 'high']);
  });
});
