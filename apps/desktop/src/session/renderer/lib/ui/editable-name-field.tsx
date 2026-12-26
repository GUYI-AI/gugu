import { Input } from '@renderer/lib/ui/input';
import { cn } from '@renderer/utils/utils';

interface EditableNameFieldProps {
  value: string;
  onChange: (value: string) => void;
  onBlur?: React.FocusEventHandler<HTMLInputElement>;
  placeholder?: string;
  maxLength?: number;
  autoFocus?: boolean;
  className?: string;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
}

export function EditableNameField({
  value,
  onChange,
  onBlur,
  placeholder,
  maxLength,
  autoFocus,
  className,
  onKeyDown,
}: EditableNameFieldProps) {
  return (
    <Input
      autoFocus={autoFocus}
      value={value}
      placeholder={placeholder}
      maxLength={maxLength}
      className={cn('border-none bg-transparent px-0 text-lg', className)}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    />
  );
}
