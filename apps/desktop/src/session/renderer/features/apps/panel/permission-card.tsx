import { Lock } from '@/lib/icons';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { describeCapability } from '../app-consent';
import { declaredPermissions, permissionSide } from '@shared/extensions/catalog';
import { EXTENSION_CAPABILITIES, type ExtensionCapability, type ExtensionManifest } from '@shared/extensions/manifest';
import { PermissionIcon } from './permission-icon';
import './app-store.css';

const isCapability = (key: string): key is ExtensionCapability => (EXTENSION_CAPABILITIES as readonly string[]).includes(key);

/** What an App may see and do, from its permission keys alone (a capability, or a host it may reach): the App page's card.
 * `none`: said when there are none. */
export function PermissionCard({ needs, none }: { needs: readonly string[]; none?: string }) {
  const { translate } = useSessionMessages();
  const manifest = { permissions: { capabilities: needs.filter(isCapability), network: needs.filter((key) => !isCapability(key)) }, contributes: {} } as unknown as ExtensionManifest;
  const permissions = declaredPermissions(manifest);
  return (
    <div className="mk-card" data-testid="permission-card">
      {permissions.length === 0 && <div className="mk-pl"><Lock className="size-4" /><span>{none ?? translate('apps.permissionsNone')}</span></div>}
      {(['see', 'do'] as const).map((side) => {
        const list = permissions.filter((permission) => permissionSide(permission) === side);
        return list.length > 0 && <div key={side}>
          <span className="mk-perm-k">{translate(side === 'see' ? 'apps.permissionsSee' : 'apps.permissionsDo')}</span>
          {list.map((permission) => <div className="mk-pl" key={permission.key}>
            <PermissionIcon permission={permission} side={side} />
            <span>{permission.kind === 'network' ? translate('apps.permissionsNetwork', { hosts: permission.host }) : describeCapability(permission.key, manifest, translate)}</span>
          </div>)}
        </div>;
      })}
    </div>
  );
}
