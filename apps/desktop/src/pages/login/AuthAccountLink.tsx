import { Button } from '@/components/ui/Button'

export function AuthAccountLink({ label, disabled, onClick }: {
  label: string
  disabled: boolean
  onClick: () => void
}) {
  return <Button type="button" variant="ghost" size="sm" className="gugu-auth-account-link" disabled={disabled} onClick={onClick}>
    {label}
  </Button>
}
