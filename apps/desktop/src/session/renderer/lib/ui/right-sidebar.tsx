import * as React from 'react';

interface RightSidebarContextValue {
  collapsed: boolean;
  toggle: () => void;
  setCollapsed: (next: boolean) => void;
}

const RightSidebarContext = React.createContext<RightSidebarContextValue | undefined>(undefined);

interface RightSidebarProviderProps {
  children: React.ReactNode;
}

export function RightSidebarProvider({
  children,
}: RightSidebarProviderProps) {
  const [collapsed, setCollapsedState] = React.useState<boolean>(false);

  const setCollapsed = React.useCallback((next: boolean) => {
    setCollapsedState(next);
  }, []);

  const toggle = React.useCallback(() => {
    setCollapsedState((prev) => !prev);
  }, []);

  const value = React.useMemo<RightSidebarContextValue>(
    () => ({ collapsed, toggle, setCollapsed }),
    [collapsed, toggle, setCollapsed]
  );

  return <RightSidebarContext.Provider value={value}>{children}</RightSidebarContext.Provider>;
}

