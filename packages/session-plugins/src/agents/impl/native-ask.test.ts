import { AMP_PLUGIN_CONTENT } from './amp/plugin-file';
import { declaresSessionTuiLeg, type NativeAskControl } from '@gugu/session-core/agents/plugins';
import { describe, expect, it } from 'vitest';
import { pluginRegistry } from '../registry';

const legs = pluginRegistry.getAll().flatMap((plugin) => {
  const bundle = plugin.capabilities.sessionBundle;
  const surfaces = new Set<string>(bundle.surfaces);
  // Codex's terminal is its app-server surface; every other terminal leg is declared as `tui`.
  if (declaresSessionTuiLeg(bundle) && !surfaces.has('app-server')) surfaces.add('tui');
  return [...surfaces].map((surface) => ({
    id: plugin.metadata.id,
    surface,
    plugin,
    control: bundle.nativeAsk?.[surface as 'tui'] as NativeAskControl | undefined,
  }));
});

describe('the native question tool of every harness', () => {
  it('is declared for every surface a harness runs', () => {
    expect(legs.filter((leg) => !leg.control).map((leg) => `${leg.id}:${leg.surface}`)).toEqual([]);
  });

  const launched = legs.flatMap((leg) => leg.control?.kind === 'launch' ? [{ ...leg, control: leg.control }] : []);

  it.each(launched)('is on the $id $surface launch', ({ surface, plugin, control }) => {
    const started = surface === 'tui'
      ? plugin.behavior.prompt!.buildCommand({ cli: 'harness', model: '', permissionMode: 'edit' })
      : plugin.behavior.acp!.buildSpawn({ cwd: '/work', cli: 'harness', env: {}, adapterEntry: '/bridge.js' });
    expect(started.args).toEqual(expect.arrayContaining([...control.args ?? []]));
    expect(started.env).toMatchObject(control.env ?? {});
  });

  const filed = legs.flatMap((leg) => leg.control?.kind === 'file' ? [{ ...leg, control: leg.control }] : []);

  it.each(filed)('is turned off by a config file on $id $surface', ({ surface, plugin, control }) => {
    const made = plugin.behavior.sessionBundle!.materialize(
      { surface: surface as 'tui', lifecycle: 'fresh', cwd: '/work' },
      { env: { GUGU_HOME: '/gugu' }, mcpServers: [], promptBlocks: {}, model: null, autonomy: null, packages: [] },
    );
    const file = made.artifacts.find((artifact) => artifact.content === control.content);
    expect(made.argsAppend.join(' ')).toContain(file!.path);
  });

  it('is refused by the Amp plugin', () => {
    const amp = legs.find((leg) => leg.id === 'amp')!.control;
    expect(amp?.kind === 'hook' && amp.tools.every((tool) => AMP_PLUGIN_CONTENT.includes(`'${tool}'`))).toBe(true);
  });
});
