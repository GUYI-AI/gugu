import { createContext, useContext, type ReactNode } from 'react';
import { SettingsNote } from '@/components/settings/SettingsPrimitives';

/**
 * 这一页画在壳的设置弹窗里(product spec):页名与 ✕ 在弹窗自己的标题栏上,这里 ❌ 再画一遍名字、
 * ❌ 吸顶。说明照旧留在内容最上面,说明用设置弹窗那一种(SettingsNote)。
 */
const InSettingsPanelContext = createContext(false);

export function InSettingsPanelProvider({ children }: { children: ReactNode }) {
  return <InSettingsPanelContext.Provider value={true}>{children}</InSettingsPanelContext.Provider>;
}

export function PageHeader({
  title,
  description,
  children,
  sticky = false,
  aside,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  sticky?: boolean;
  /** 标题与说明右边那一格(App 页的搜索框,#7059 原型「顶上『App』+ 一句话,右边搜索」)。 */
  aside?: ReactNode;
}) {
  if (useContext(InSettingsPanelContext)) {
    if (!description && !children && !aside) return null;
    return (
      <div className="flex flex-col gap-4">
        {aside ? <div className="ml-auto flex shrink-0 [-webkit-app-region:no-drag]">{aside}</div> : null}
        {description ? <SettingsNote>{description}</SettingsNote> : null}
        {children}
      </div>
    );
  }
  const heading = (
      <div className="flex min-w-0 flex-col gap-1 [-webkit-app-region:drag]">
        <div className="flex min-w-0 items-center" data-slot="page-title-row">
          <h2 className="gg-type-page-title shrink-0">{title}</h2>
        </div>
        {description ? <p className="text-sm text-foreground-muted">{description}</p> : null}
      </div>
  );
  const body = (
    <div className="flex flex-col gap-6">
      {aside ? (
        <div className="flex items-start justify-between gap-4">
          {heading}
          <div className="flex shrink-0 [-webkit-app-region:no-drag]">{aside}</div>
        </div>
      ) : (
        heading
      )}
      {children ? <div className="flex flex-col gap-4 [-webkit-app-region:no-drag]">{children}</div> : null}
    </div>
  );

  if (!sticky) return body;

  return (
    <div className="sticky top-0 z-10 bg-background pt-10 pb-4 [-webkit-app-region:drag]">{body}</div>
  );
}
