import { CN_BUILD } from '@gugu/core/shared/region';
import { useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import { SectionLabel } from '@/components/ui/SectionLabel';
import { Check, Plus, Trash2 } from '@/lib/icons';
import { toast } from '@renderer/lib/hooks/use-toast';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import {
  chooseThemePack,
  readThemePackChoice,
  removeImportedThemePack,
  resetThemePacks,
  restoreThemePackChoice,
  type ThemePackChoice,
} from '@renderer/lib/theme/theme-pack-store';
import {
  GUGU_DEFAULT_SWATCH,
  groundCss,
  packModes,
  resolvePalette,
  type ThemeMode,
  type ThemePack,
  type ThemeSwatch,
} from '@renderer/lib/theme/theme-packs';
import { useThemePacks } from '@renderer/lib/theme/use-theme-packs';
import { readEffectiveHostTheme, subscribeToHostTheme } from '@renderer/lib/theme/host-theme';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { cn } from '@renderer/utils/utils';

type Translate = ReturnType<typeof useSessionMessages>['translate'];

function kindOf(pack: ThemePack): 'dual' | ThemeMode {
  const modes = packModes(pack);
  return modes.length === 2 ? 'dual' : modes[0];
}

function resolvedModes(pack: ThemePack): Partial<Record<ThemeMode, ThemeSwatch>> {
  const out: Partial<Record<ThemeMode, ThemeSwatch>> = {};
  for (const mode of packModes(pack)) out[mode] = resolvePalette(pack.modes[mode]!, mode);
  return out;
}

const ACCENTS = ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta'] as const;

/**
 * 一个模式的小咕咕:窗口底上的会话列表(选中那行是这族的强调色)、内容区一来一回两个气泡和输入框,全用这族自己的颜色画。
 * 只画色块不写字:9px 的字读不出来,色块反而看得出正文、次级字和强调色各是什么。
 */
function ThemeThumb({ colors }: { colors: ThemeSwatch }) {
  const vars = {
    '--t-ground': groundCss(colors.ground), '--t-bg': colors.bg, '--t-card': colors.card,
    '--t-fg': colors.fg, '--t-muted-fg': colors.mutedFg, '--t-live': colors.live,
  } as CSSProperties;
  const line = 'block h-2 rounded-full';
  return (
    <div className="flex min-w-0 flex-1 [background:var(--t-ground)]" style={vars}>
      <div className="flex w-[30%] flex-col gap-2 px-1 py-2">
        <span className="h-3 rounded-[3px] bg-[color-mix(in_oklab,var(--t-live)_28%,transparent)]" />
        {[0, 1, 2].map((i) => <span key={i} className={cn(line, 'w-4/5 bg-[color-mix(in_oklab,var(--t-fg)_14%,transparent)]')} />)}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2 bg-[var(--t-bg)] p-2">
        <div className="flex w-4/5 flex-col gap-1 self-start rounded-md bg-[color-mix(in_oklab,var(--t-bg),var(--t-fg)_7%)] p-1">
          <span className={cn(line, 'w-full bg-[var(--t-fg)]')} />
          <span className={cn(line, 'w-1/2 bg-[var(--t-muted-fg)]')} />
        </div>
        <div className="w-3/5 self-end rounded-md bg-[color-mix(in_oklab,var(--t-live)_18%,var(--t-bg))] p-1">
          <span className={cn(line, 'w-full bg-[var(--t-live)]')} />
        </div>
        <div className="mt-auto flex h-4 items-center justify-end rounded-[5px] bg-[var(--t-card)] px-1 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--t-fg)_12%,transparent)]">
          <span className="size-2 rounded-full bg-[var(--t-live)]" />
        </div>
      </div>
    </div>
  );
}

/** 这族的六个终端色(红黄绿青蓝紫):各家主题最认得出来的就是这几个色。上游没给的那几个不画。 */
function AccentDots({ ansi }: { ansi: ThemeSwatch['ansi'] }) {
  const dots = ACCENTS.map((name) => ansi[name]).filter((value): value is string => Boolean(value));
  if (!dots.length) return null;
  return (
    <span aria-hidden className="flex shrink-0 -space-x-1">
      {dots.map((value, i) => <span key={i} className="size-3 rounded-full ring-1 ring-background-1" style={{ background: value }} />)}
    </span>
  );
}

/**
 * 一张主题卡(咕咕默认和各族共用这一个)。双模式的预览左浅右深各占一半,只有一个模式的占满并在名字旁注明;
 * 名字可以折行,❌ 截断。作者和许可证在悬停提示里。
 */
function ThemeCard({
  pack,
  swatches,
  previewMode,
  selected,
  onChoose,
  onRemove,
  translate,
}: {
  pack: ThemePack | null;
  swatches: Partial<Record<ThemeMode, ThemeSwatch>>;
  previewMode: ThemeMode;
  selected: boolean;
  onChoose: () => void;
  onRemove?: () => void;
  translate: Translate;
}) {
  const name = pack?.name ?? translate('themes.default');
  const kind = pack ? kindOf(pack) : 'dual';
  const shown = (['light', 'dark'] as const).filter((mode) => swatches[mode]);
  const dotsMode = swatches[previewMode] ? previewMode : shown[0];
  const credit = pack ? `${pack.source.author} · ${pack.source.license || '—'}` : 'Gugu';
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={onChoose}
        aria-pressed={selected}
        title={credit}
        className={cn(
          'flex w-full flex-col gap-2 rounded-lg border border-border bg-background-1 p-2 text-left text-foreground transition-colors hover:state-hover-layer active:state-press-layer',
          selected && 'border-[var(--live)] shadow-[0_0_0_1px_var(--live)]'
        )}
      >
        <div aria-hidden className="flex h-24 overflow-hidden rounded-md shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--fg)_8%,transparent)]">
          {shown.map((mode) => <ThemeThumb key={mode} colors={swatches[mode]!} />)}
        </div>
        <div className="flex items-start gap-2 px-1">
          <span className="min-w-0 flex-1 text-sm leading-5 font-medium break-words">
            {name}
            {kind !== 'dual' && <span className="ml-2 text-xs font-normal text-foreground-muted">{translate(`themes.mode.${kind}`)}</span>}
          </span>
          <span className="flex h-5 items-center gap-2">
            <AccentDots ansi={swatches[dotsMode]?.ansi ?? {}} />
            {selected && <Check aria-hidden className="size-4 text-[var(--live)]" />}
          </span>
        </div>
      </button>
      {onRemove && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="absolute top-3 right-3 bg-background/70 opacity-0 transition-opacity group-kbd-focus:opacity-100 group-hover:opacity-100"
          onClick={onRemove}
          aria-label={translate('themes.removeNamed', { name })}
        >
          <Trash2 />
        </Button>
      )}
    </div>
  );
}

/**
 * 主题选择(owner 2026-11-07)。点卡片 = 立即换,底下一条可撤销的提示。导入的主题卡片上有删除。
 * 这一格只作用于这台电脑(别的格分机器,这一格不分)。
 * 在设置 → 界面最上面(owner 11-26 从「通用」挪来)。
 */
export function ThemePackSettings() {
  const { translate } = useSessionMessages();
  const { packs, slots } = useThemePacks();
  const effective = useSyncExternalStore(subscribeToHostTheme, readEffectiveHostTheme, readEffectiveHostTheme);
  const showImport = useShowModal('themeImportModal');
  const resolved = useMemo(() => new Map(packs.map((pack) => [pack.id, resolvedModes(pack)])), [packs]);

  const offerUndo = (title: string, before: ThemePackChoice) => {
    toast({
      key: 'theme-pack-choice',
      title,
      action: { label: translate('themes.undo'), onClick: () => restoreThemePackChoice(before) },
      duration: 6000,
    });
  };

  const choose = (pack: ThemePack) => {
    const before = chooseThemePack(pack.id);
    const modes = packModes(pack);
    const switched = modes.length === 1 && modes[0] !== effective;
    offerUndo(
      switched ? translate(modes[0] === 'dark' ? 'themes.appliedDark' : 'themes.appliedLight', { name: pack.name }) : translate('themes.applied', { name: pack.name }),
      before
    );
  };

  const reset = () => {
    const before = readThemePackChoice();
    resetThemePacks();
    offerUndo(translate('themes.reset'), before);
  };

  const guguDefault = (
    <ThemeCard
      pack={null}
      swatches={GUGU_DEFAULT_SWATCH}
      previewMode={effective}
      selected={!slots[effective]}
      onChoose={reset}
      translate={translate}
    />
  );
  return (
    <div className="flex flex-col text-foreground">
      <SectionLabel
        role="heading"
        aria-level={2}
        trailing={
          CN_BUILD ? undefined : <Button variant="ghost" size="xs" className="text-foreground-muted" onClick={() => showImport({})}>
            <Plus className="size-3" />
            {translate('themes.import')}
          </Button>
        }
      >
        {translate('themes.title')}
      </SectionLabel>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3 py-4">
        {guguDefault}
        {packs.map((pack) => (
          <ThemeCard
            key={pack.id}
            pack={pack}
            swatches={resolved.get(pack.id) ?? {}}
            previewMode={effective}
            selected={slots[effective] === pack.id}
            onChoose={() => choose(pack)}
            onRemove={pack.source.kind === 'builtin' ? undefined : () => {
              removeImportedThemePack(pack.id);
              toast({ title: translate('themes.removed', { name: pack.name }) });
            }}
            translate={translate}
          />
        ))}
      </div>
    </div>
  );
}
