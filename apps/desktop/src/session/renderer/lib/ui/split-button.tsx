import { ChevronDown } from '@/lib/icons'
import { useState, type ReactNode } from 'react';
import { cn } from '@renderer/utils/utils';
import { Button, type ButtonProps } from './button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './dropdown-menu';

export interface SplitButtonAction {
  value: string;
  label: string;
  description?: string;
  action: () => void;
}

type SplitButtonSize = 'xs' | 'sm' | 'default';

interface SplitButtonProps {
  actions: SplitButtonAction[];
  defaultValue?: string;
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  icon?: ReactNode;
  variant?: ButtonProps['variant'];
  size?: SplitButtonSize;
  className?: string;
  onValueChange?: (value: string) => void;
}

const chevronConfig: Record<SplitButtonSize, { px: string; iconSize: string }> = {
  xs: { px: 'px-1', iconSize: 'size-3' },
  sm: { px: 'px-1.5', iconSize: 'size-3.5' },
  default: { px: 'px-2', iconSize: 'size-4' },
};

export function SplitButton({
  actions,
  defaultValue,
  disabled,
  loading,
  loadingLabel,
  icon,
  variant = 'default',
  size = 'default',
  className,
  onValueChange,
}: SplitButtonProps) {
  const [selectedValue, setSelectedValue] = useState(defaultValue ?? actions[0]?.value);

  const selectedAction = actions.find((a) => a.value === selectedValue) ?? actions[0];
  if (!selectedAction) return null;

  const { px, iconSize } = chevronConfig[size];
  const isDisabled = disabled || loading;

  if (actions.length === 1) {
    return (
      <Button variant={variant} size={size} className={className} onClick={selectedAction.action} disabled={isDisabled}>
        {icon}
        {loading ? (loadingLabel ?? 'Loading...') : selectedAction.label}
      </Button>
    );
  }

  return (
    <div data-slot="split-button" className={cn('flex items-center', className)}>
      <Button
        variant={variant}
        size={size}
        className="min-w-0 flex-1 shrink rounded-r-none"
        onClick={selectedAction.action}
        disabled={isDisabled}
      >
        {icon}
        {loading ? (loadingLabel ?? 'Loading...') : selectedAction.label}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant={variant}
              size={size}
              className={cn('rounded-l-none border-l', px)}
              disabled={isDisabled}
            />
          }
        >
          <ChevronDown className={iconSize} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={selectedValue}
            onValueChange={(value) => {
              setSelectedValue(value);
              onValueChange?.(value);
            }}
          >
            {actions.map((action) => (
              <DropdownMenuRadioItem key={action.value} value={action.value}>
                {/* The two lines stack in one column, so the row's check stays at its end, beside them. */}
                <span className="flex min-w-0 flex-col gap-1">
                  <span>{action.label}</span>
                  {action.description && (
                    <span className="text-xs whitespace-normal text-foreground-muted">
                      {action.description}
                    </span>
                  )}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
