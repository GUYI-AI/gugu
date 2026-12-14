import { type ComponentPropsWithRef, forwardRef } from "react";

import { Tooltip } from "@/components/ui/Tooltip";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";

type TooltipIconButtonProps = ComponentPropsWithRef<typeof Button> & {
  tooltip: string;
  side?: "top" | "bottom" | "left" | "right";
};

export const TooltipIconButton = forwardRef<
  HTMLButtonElement,
  TooltipIconButtonProps
>(({ children, tooltip, side = "bottom", className, ...rest }, ref) => {
  return (
    <Tooltip.Provider delay={0}>
      <Tooltip.Root>
        <Tooltip.Trigger render={
          <Button
            variant="ghost"
            size="icon"
            {...rest}
            className={cn(
              "aui-button-icon size-6 p-1 active:scale-90",
              className,
            )}
            ref={ref}
          >
            {children}
            <span className="aui-sr-only sr-only">{tooltip}</span>
          </Button>
        } />
        <Tooltip.Portal>
          <Tooltip.Positioner side={side} sideOffset={6}>
            {/* @@@shadow-lift (Refs #6105) — tooltip 用 surface 档圆角和 lift 阴影。
                @@@float-one-edge (Refs #6104) — 去掉 border:浮层只留 lift 那一层。 */}
            <Tooltip.Popup className="bg-popover text-popover-foreground rounded-[var(--radius-surface)] px-2 py-1 text-xs shadow-[var(--shadow-lift)]">
              {tooltip}
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
});

TooltipIconButton.displayName = "TooltipIconButton";
