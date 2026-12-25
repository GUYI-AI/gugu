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

describe('declared levels on a model codex already knows', () => {
  const ladder = (...efforts: string[]) => efforts.map((effort) => ({ effort, description: effort }));
  const listed = (slug: string, efforts: string[], table: { slug: string; supported_reasoning_levels: unknown }[]) =>
    codexModelCatalog([{ id: slug, displayName: slug, contextWindow: null, efforts }], table)
      .models[0]!.supported_reasoning_levels.map((level: { effort: string }) => level.effort);

  it('adds none, which no ladder lists, so thinking can be switched off', () => {
    const table = [{ slug: 'gpt-5.6-terra', supported_reasoning_levels: ladder('low', 'high') }];
    expect(listed('gpt-5.6-terra', ['none', 'low', 'high'], table)).toEqual(['low', 'high', 'none']);
  });

  it('leaves out a level this codex does not know: 0.136.0 does not start on a ladder naming max', () => {
    const old = [{ slug: 'gpt-5.5', supported_reasoning_levels: ladder('low', 'high', 'xhigh') }];
    expect(listed('gpt-5.5', ['high', 'max'], old)).toEqual(['low', 'high', 'xhigh']);
    // A later table names max on another model, so this codex reads it.
    const later = [...old, { slug: 'gpt-5.6-sol', supported_reasoning_levels: ladder('low', 'max') }];
    expect(listed('gpt-5.5', ['high', 'max'], later)).toEqual(['low', 'high', 'xhigh', 'max']);
  });
});
