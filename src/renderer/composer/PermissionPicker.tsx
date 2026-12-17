import { ShieldCheck, ShieldOff } from 'lucide-react'
import { PERMISSION_PROFILES } from '../../shared/types'
import type { PermissionProfile } from '../../shared/types'
import { RunMenu, SettingLabel } from './RunSettings'

/** Auto: Claude's auto mode, Codex asking with auto review (the default). Full access: no approvals. */
export const PERMISSION_LABEL: Record<PermissionProfile, string> = { auto: 'Auto', full: 'Full access' }

const shields = { auto: <ShieldCheck />, full: <ShieldOff /> }

export function PermissionPicker({
  value,
  disabled,
  onChange,
}: {
  value: PermissionProfile
  disabled?: boolean
  onChange(profile: PermissionProfile): void
}) {
  return (
    <RunMenu
      name="Permissions"
      shown={PERMISSION_LABEL[value]}
      icon={shields[value]}
      disabled={disabled}
      items={PERMISSION_PROFILES.map((p) => ({
        label: PERMISSION_LABEL[p],
        content: <SettingLabel icon={shields[p]}>{PERMISSION_LABEL[p]}</SettingLabel>,
        selected: p === value,
        onSelect: () => onChange(p),
      }))}
    />
  )
}
