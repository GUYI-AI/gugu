import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { CONVERTED_CONNECTION_ENV, PLATFORM_MODELS_ENV, codexModelCatalog, memoizeSuccess, readCodexBundledCatalog, writeCodexModelCatalog } from './codex-model-catalog.mjs';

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

it('bounds only the local catalog command, reports a timeout and lets the next caller try once', async () => {
  const first = Promise.withResolvers<{ stdout: string; stderr: string }>();
  const run = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ stdout: await readBundled(), stderr: '' });
  const read = memoizeSuccess(() => readCodexBundledCatalog(run, 'codex', {}));
  const env = { [PLATFORM_MODELS_ENV]: facts };
  const prefetch = read();
  const opening = writeCodexModelCatalog(env, read);
  expect(read.current()).toBe(prefetch);
  expect(run).toHaveBeenCalledExactlyOnceWith('codex', ['debug', 'models', '--bundled'], expect.objectContaining({ timeout: 300_000 }));
  first.reject(Object.assign(new Error('Timed out'), { timedOut: true }));
  await expect(opening).rejects.toMatchObject({
    message: expect.stringContaining('codex debug models --bundled'), data: { codexStartupKind: 'timeout' },
  });
  expect(read.current()).toBeNull();
  const retry = await writeCodexModelCatalog(env, read);
  try {
    expect(retry.args).toHaveLength(2);
    expect(await read()).toBe(await readBundled());
    expect(run).toHaveBeenCalledTimes(2);
  } finally { retry.dispose(); }
});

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

describe('declared levels in the installed Codex catalog', () => {
  const ladder = (...efforts: string[]) => efforts.map((effort) => ({ effort, description: effort }));
  const listed = (slug: string, efforts: string[], table: { slug: string; supported_reasoning_levels: unknown }[]) =>
    codexModelCatalog([{ id: slug, displayName: slug, contextWindow: null, efforts }], table)
      .models[0]!.supported_reasoning_levels.map((level: { effort: string }) => level.effort);

  it('adds none, which no ladder lists, so thinking can be switched off', () => {
    const table = [{ slug: 'gpt-5.6-terra', supported_reasoning_levels: ladder('low', 'high') }];
    expect(listed('gpt-5.6-terra', ['none', 'low', 'high'], table)).toEqual(['low', 'high', 'none']);
  });

  it('writes the legacy summary field and only readable efforts for a gateway alias', () => {
    const old = [{ slug: 'gpt-5.5', supports_reasoning_summaries: true, supported_reasoning_levels: ladder('low', 'high') }];
    const efforts = ['none', 'low', 'high', 'max'];
    const facts = ['relay-model', 'gpt-5.5'].map(id => ({ id, displayName: id, contextWindow: null, efforts }));
    const { models } = codexModelCatalog(facts, old);
    expect(models[0]).toMatchObject({ slug: 'relay-model', supports_reasoning_summaries: true });
    expect(models[1]).toMatchObject({ slug: 'gpt-5.5', supports_reasoning_summaries: true });
    expect(listed('relay-model', efforts, old)).toEqual(['none', 'low', 'high']);
    const unsupported = codexModelCatalog([{ ...facts[0]!, efforts: ['max'] }], old);
    expect(unsupported.models[0]).toMatchObject({ supports_reasoning_summaries: false, supported_reasoning_levels: [] });
    expect(listed('relay-model', efforts, [...old, { slug: 'new-model', supported_reasoning_levels: ladder('max') }]))
      .toEqual(efforts);
  });

  it('leaves out a level this codex does not know: 0.136.0 does not start on a ladder naming max', () => {
    const old = [{ slug: 'gpt-5.5', supported_reasoning_levels: ladder('low', 'high', 'xhigh') }];
    expect(listed('gpt-5.5', ['high', 'max'], old)).toEqual(['low', 'high', 'xhigh']);
    // A later table names max on another model, so this codex reads it.
    const later = [...old, { slug: 'gpt-5.6-sol', supported_reasoning_levels: ladder('low', 'max') }];
    expect(listed('gpt-5.5', ['high', 'max'], later)).toEqual(['low', 'high', 'xhigh', 'max']);
  });
});
